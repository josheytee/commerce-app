import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService, PaymentOutcome } from 'src/modules/vendor/orders/payments/checkout-payment.service';
import { CheckoutExpiryService } from 'src/modules/vendor/orders/payments/checkout-expiry.service';

describe('order flow against Postgres', () => {
  let t: TestApp;
  let cart: CartService;
  let orders: OrderService;
  let payments: CheckoutPaymentService;

  beforeAll(async () => {
    t = await startTestApp();
    cart = t.app.get(CartService);
    orders = t.app.get(OrderService);
    payments = t.app.get(CheckoutPaymentService);
  });
  afterAll(async () => t?.close());

  const stock = async (inventoryId: number) => {
    const inv = await (t.sequelize.models as any).InventoryModel.findByPk(inventoryId);
    return { stock: Number(inv.stock_quantity), reserved: Number(inv.reserved_quantity) };
  };

  async function checkout(qty = 2, opts: any = {}) {
    const buyer = await makeCustomer(t.sequelize);
    const item = await makeProduct(t.sequelize, opts);
    await cart.addToCart(buyer.customer.id, {
      product_id: item.product.id,
      product_variant_id: item.variant.id,
      store_id: item.store.id,
      quantity: qty,
    } as any);
    const result = await orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    return { buyer, item, result };
  }

  it('reserves stock at checkout and takes it when Flutterwave confirms payment', async () => {
    const { item, result } = await checkout(2, { stock: 5, price: 10000 });
    expect(result.payment_url).toContain('checkout.example');
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 2 });

    const total = Number(result.checkout_session.total_amount);
    expect(t.flutterwave.pages.at(-1)).toMatchObject({ amount: total, currency: 'NGN' });

    const tx = t.flutterwave.pay('successful');
    const status = await payments.handleWebhook(tx.id);
    expect(status.outcome).toBe(PaymentOutcome.CONFIRMED);
    expect(status.payment_status).toBe('paid');
    expect(await stock(item.inventory.id)).toEqual({ stock: 3, reserved: 0 });

    // The same webhook again changes nothing.
    await payments.handleWebhook(tx.id);
    expect(await stock(item.inventory.id)).toEqual({ stock: 3, reserved: 0 });
  });

  it('confirms payment for a digital product and records its delivery', async () => {
    const buyer = await makeCustomer(t.sequelize);
    const item = await makeProduct(t.sequelize, { price: 5000 });
    await item.product.update({ product_type: 'digital' });
    await (t.sequelize.models as any).DigitalFileModel.create({
      vendor_id: item.vendor.id,
      product_id: item.product.id,
      variant_id: item.variant.id,
      storage_key: 'digital/test/file',
      file_name: 'Guide.pdf',
      mime_type: 'application/pdf',
      size_bytes: 10,
    });
    await cart.addToCart(buyer.customer.id, {
      product_id: item.product.id,
      product_variant_id: item.variant.id,
      store_id: item.store.id,
      quantity: 1,
    } as any);
    await orders.createCheckoutFromCart(
      buyer.customer.id,
      buyer.address.id,
      randomUUID(),
    );

    const status = await payments.handleWebhook(
      t.flutterwave.pay('successful').id,
    );
    expect(status.outcome).toBe(PaymentOutcome.CONFIRMED);

    const m = t.sequelize.models as any;
    const orderItem = await m.OrderItemModel.findOne({
      where: { variant_id: item.variant.id },
    });
    expect(orderItem.fulfillment_type).toBe('digital');
    // Nothing to ship: complete once paid
    expect((await m.OrderModel.findByPk(orderItem.order_id)).status).toBe('completed');
    const delivery = await m.DigitalDeliveryModel.findOne({
      where: { order_item_id: orderItem.id },
    });
    expect(delivery).toMatchObject({ variant_id: item.variant.id });
  });

  it('does not confirm an underpayment', async () => {
    const { item } = await checkout(1, { stock: 5 });
    const tx = t.flutterwave.pay('successful', { amount: 1 });
    const status = await payments.handleWebhook(tx.id);
    expect(status.outcome).toBe(PaymentOutcome.AMOUNT_MISMATCH);
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 1 });
  });

  it('releases stock when the payment fails', async () => {
    const { item } = await checkout(2, { stock: 5 });
    const tx = t.flutterwave.pay('failed');
    const status = await payments.handleWebhook(tx.id);
    expect(status.outcome).toBe(PaymentOutcome.FAILED);
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 0 });
  });

  it('cancelling a paid order restocks it and records a refund', async () => {
    const { buyer, item, result } = await checkout(2, { stock: 5 });
    await payments.handleWebhook(t.flutterwave.pay('successful').id);
    const order = result.orders[0];
    await orders.cancelOrder(order.id, 'changed my mind', 'customer', buyer.customer.id);
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 0 });
    const refunds = await (t.sequelize.models as any).RefundModel.findAll({ where: { order_id: order.id } });
    expect(refunds).toHaveLength(1);
    expect(Number(refunds[0].amount)).toBe(Number(result.checkout_session.total_amount));
  });

  it('cancelling an unpaid checkout releases stock and a late payment is flagged', async () => {
    const { buyer, item, result } = await checkout(1, { stock: 5 });
    await orders.cancelOrder(result.orders[0].id, undefined, 'customer', buyer.customer.id);
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 0 });
    const status = await payments.handleWebhook(t.flutterwave.pay('successful').id);
    expect(status.outcome).toBe(PaymentOutcome.PAID_AFTER_CLOSE);
    expect(await stock(item.inventory.id)).toEqual({ stock: 5, reserved: 0 });
  });

  it('the sweep expires an overdue checkout, or applies a payment whose webhook was missed', async () => {
    const sweep = t.app.get(CheckoutExpiryService);
    const unpaid = await checkout(1, { stock: 5 });
    const paid = await checkout(1, { stock: 5 });
    t.flutterwave.pay('successful'); // for `paid`, never delivered by webhook
    const past = new Date(Date.now() - 2 * 3600_000);
    await (t.sequelize.models as any).CheckoutSessionModel.update(
      { expires_at: past },
      { where: { id: [unpaid.result.checkout_session.id, paid.result.checkout_session.id] } },
    );
    const res = await sweep.sweep();
    expect(res).toMatchObject({ expired: 1, recovered: 1 });
    expect(await stock(unpaid.item.inventory.id)).toEqual({ stock: 5, reserved: 0 });
    expect(await stock(paid.item.inventory.id)).toEqual({ stock: 4, reserved: 0 });
  });

  it('two customers cannot both buy the last unit', async () => {
    const item = await makeProduct(t.sequelize, { stock: 1 });
    const buyers = await Promise.all([makeCustomer(t.sequelize), makeCustomer(t.sequelize)]);
    const results = await Promise.allSettled(
      buyers.map((b) =>
        cart.addToCart(b.customer.id, {
          product_id: item.product.id,
          product_variant_id: item.variant.id,
          store_id: item.store.id,
          quantity: 1,
        } as any),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await stock(item.inventory.id)).toEqual({ stock: 1, reserved: 1 });
  });

  it("refuses another customer's address", async () => {
    const a = await makeCustomer(t.sequelize);
    const b = await makeCustomer(t.sequelize);
    const item = await makeProduct(t.sequelize);
    await cart.addToCart(a.customer.id, {
      product_id: item.product.id, product_variant_id: item.variant.id, store_id: item.store.id, quantity: 1,
    } as any);
    await expect(
      orders.createCheckoutFromCart(a.customer.id, b.address.id, randomUUID()),
    ).rejects.toThrow(/not found/i);
  });

  it('the customer can track a shipped order; others cannot see it', async () => {
    const { buyer, result } = await checkout(1, { stock: 5 });
    await payments.handleWebhook(t.flutterwave.pay('successful').id);
    const orderId = result.orders[0].id;
    await orders.shipOrder(orderId, 'TRK-123', 'GIG Logistics');

    const token = await login(t.app, buyer.user.email);
    const res = await request(t.app.getHttpServer())
      .get(`/api/orders/${orderId}/tracking`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('out_for_delivery');
    expect(res.body.data.shipments).toEqual([
      expect.objectContaining({ tracking_number: 'TRK-123', carrier: 'GIG Logistics', status: 'out_for_delivery' }),
    ]);

    const stranger = await makeCustomer(t.sequelize);
    const other = await request(t.app.getHttpServer())
      .get(`/api/orders/${orderId}/tracking`)
      .set('Authorization', `Bearer ${await login(t.app, stranger.user.email)}`);
    expect(other.status).toBe(404);
  });
});
