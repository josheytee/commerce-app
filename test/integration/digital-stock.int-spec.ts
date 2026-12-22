/**
 * Digital sales do not hold stock (V1 sprint FIN-6). The cart used to
 * reserve stock for digital lines and payment never released it, so every
 * digital sale used up a unit for good.
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';

describe('digital stock', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  async function digitalShop() {
    const shop = await makeProduct(t.sequelize, { price: 5000, stock: 10 });
    await shop.product.update({ product_type: 'digital' });
    const token = await login(t.app, shop.owner.email);
    const res = await http()
      .post(`/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}/files/variants/${shop.variant.id}`)
      .set('Authorization', `Bearer ${token}`)
      .attach('file', Buffer.from('%PDF-1.4 x'), { filename: 'Book.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(201);
    return shop;
  }

  async function buy(shop: any, quantity = 1, pay = true) {
    const buyer = await makeCustomer(t.sequelize);
    const cart = t.app.get(CartService);
    await cart.addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity,
    } as any);
    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    if (pay) await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
    return { buyer, order: await m().OrderModel.findByPk(orders[0].id) };
  }

  const inventory = async (shop: any) => {
    const row = await m().InventoryModel.findByPk(shop.inventory.id);
    return { stock: row.stock_quantity, reserved: row.reserved_quantity };
  };

  it('three digital sales leave stock and reservations untouched', async () => {
    const shop = await digitalShop();
    for (let i = 0; i < 3; i++) {
      const { order } = await buy(shop);
      expect(order.status).toBe('completed');
    }
    expect(await inventory(shop)).toEqual({ stock: 10, reserved: 0 });
    expect(await m().InventoryReservationModel.count({ where: { variant_id: shop.variant.id, status: 'held' } })).toBe(0);
  });

  it('a digital cart line holds no stock, whatever its quantity', async () => {
    const shop = await digitalShop();
    const buyer = await makeCustomer(t.sequelize);
    const cart = t.app.get(CartService);
    await cart.addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
    } as any);
    const line = await m().CartItemModel.findOne({ where: { variant_id: shop.variant.id } });
    expect(line).toMatchObject({ item_type: 'digital', inventory_reservation_id: null });
    await cart.updateItem(buyer.customer.id, line.id, 3);
    await cart.updateItem(buyer.customer.id, line.id, 2);
    expect(await inventory(shop)).toEqual({ stock: 10, reserved: 0 });
    await cart.removeItem(buyer.customer.id, line.id);
    expect(await inventory(shop)).toEqual({ stock: 10, reserved: 0 });
  });

  it('paying releases a hold made before the fix (an order-linked digital reservation)', async () => {
    const shop = await digitalShop();
    const { order } = await buy(shop, 1, false);
    const item = await m().OrderItemModel.findOne({ where: { order_id: order.id } });
    // As the cart used to: a held reservation linked to the order item
    await m().InventoryModel.update({ reserved_quantity: 1 }, { where: { id: shop.inventory.id } });
    const r = await m().InventoryReservationModel.create({
      variant_id: shop.variant.id, store_id: shop.store.id, inventory_id: shop.inventory.id,
      quantity: 1, status: 'held', expires_at: new Date(Date.now() + 600_000),
    });
    await item.update({ inventory_reservation_id: r.id });

    await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
    await order.reload();
    expect(order.status).toBe('completed');
    expect(await inventory(shop)).toEqual({ stock: 10, reserved: 0 });
    expect((await r.reload()).status).toBe('released');
  });

  it('a line added as digital whose product became physical is refused at checkout (review)', async () => {
    const shop = await digitalShop();
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 2,
    } as any);
    await shop.product.update({ product_type: 'simple' });
    const token = await login(t.app, buyer.user.email);
    const post = (u: string, body: any) => http().post(`/api/v1${u}`).set('Authorization', `Bearer ${token}`).send(body);

    const quote = await post('/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(quote.status).toBe(400);
    expect(quote.body.message).toMatch(/changed since it was added/);
    const checkout = await post('/orders/checkout/from-cart', { idempotency_key: randomUUID(), shipping_address_id: buyer.address.id });
    expect(checkout.status).toBe(400);
    expect(await m().OrderItemModel.count({ where: { variant_id: shop.variant.id } })).toBe(0);
    expect(await inventory(shop)).toEqual({ stock: 10, reserved: 0 });
  });

  it('physical lines still reserve and commit stock', async () => {
    const shop = await makeProduct(t.sequelize, { price: 5000, stock: 10 });
    await buy(shop, 2);
    expect(await inventory(shop)).toEqual({ stock: 8, reserved: 0 });
  });
});
