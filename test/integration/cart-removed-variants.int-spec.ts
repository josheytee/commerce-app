/**
 * A variant the shop removes (a product edit that drops it, or deleting the
 * product) leaves no customer's cart stuck: the line is taken out of open
 * carts and its held stock or time released. A cart that still holds one
 * gets a 400 naming the product at checkout, never "Variant N not found".
 */
import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeProduct, makeService } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';

describe('cart lines of removed variants', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const call = (token: string, method: 'post' | 'patch' | 'delete', url: string, body: any = {}) =>
    (http() as any)[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body);
  const add = (customerId: number, shop: any, quantity = 1, extra: any = {}) =>
    t.app.get(CartService).addToCart(customerId, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity, ...extra,
    } as any);
  const linesOf = (customerId: number) =>
    m().CartItemModel.findAll({ include: [{ model: m().CartModel, as: 'cart', where: { customer_id: customerId } }] });

  it('an edit that replaces a variant takes it out of carts and releases the held stock', async () => {
    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 10 });
    const other = await makeProduct(t.sequelize, { price: 2000, stock: 10 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, shop, 2);
    await add(buyer.customer.id, other, 1);
    const reservation = await m().InventoryReservationModel.findOne({ where: { variant_id: shop.variant.id } });
    expect(reservation.status).toBe('held');

    const vendorToken = await login(t.app, shop.owner.email);
    const edit = await call(vendorToken, 'patch', `/vendors/${shop.vendor.id}/products/${shop.product.id}`, {
      variants: [{ sku: `NEW-${shop.vendor.id}`, price: 1500, inventory: { stock_quantity: 4 } }],
    });
    expect(edit.status).toBe(200);
    expect(await m().ProductVariantModel.findByPk(shop.variant.id)).toBeNull(); // soft-deleted

    const lines = await linesOf(buyer.customer.id);
    expect(lines.map((l: any) => l.variant_id)).toEqual([other.variant.id]);
    await reservation.reload();
    expect(reservation.status).toBe('released');
    expect(reservation.cart_item_id).toBeNull();
    expect((await m().InventoryModel.findByPk(shop.inventory.id)).reserved_quantity).toBe(0);
    // The other shop's hold is untouched
    expect((await m().InventoryModel.findByPk(other.inventory.id)).reserved_quantity).toBe(1);

    const token = await login(t.app, buyer.user.email);
    const quote = await call(token, 'post', '/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(quote.status).toBe(200);
    expect(quote.body.data.subtotal).toBe('2000.00');
  });

  it('an edit that keeps the variant (sends its id) leaves carts alone', async () => {
    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 10 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, shop);
    const vendorToken = await login(t.app, shop.owner.email);
    const edit = await call(vendorToken, 'patch', `/vendors/${shop.vendor.id}/products/${shop.product.id}`, {
      variants: [{ id: shop.variant.id, sku: shop.variant.sku, price: 1200 }],
    });
    expect(edit.status).toBe(200);
    expect((await linesOf(buyer.customer.id)).map((l: any) => l.variant_id)).toEqual([shop.variant.id]);
  });

  it('deleting a service takes it out of carts and cancels the held time', async () => {
    const svc = await makeService(t.sequelize, { price: 5000 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, svc, 1, { booking_date: lagosDate(3), start_time: '11:00' });
    const [line] = await linesOf(buyer.customer.id);
    expect(line.service_booking_id).toBeTruthy();

    const vendorToken = await login(t.app, svc.owner.email);
    const del = await call(vendorToken, 'delete', `/vendors/${svc.vendor.id}/products/${svc.product.id}`);
    expect(del.status).toBe(200);

    expect(await linesOf(buyer.customer.id)).toHaveLength(0);
    const booking = await m().ServiceBookingModel.findByPk(line.service_booking_id);
    expect(booking.status).toBe('cancelled');
  });

  it('a cart that still holds a removed variant: quote and checkout 400 naming the product', async () => {
    const shop = await makeProduct(t.sequelize, { price: 1000, stock: 10 });
    const buyer = await makeCustomer(t.sequelize);
    await add(buyer.customer.id, shop);
    // As left by an edit made before this fix
    await m().ProductVariantModel.destroy({ where: { id: shop.variant.id } });
    const token = await login(t.app, buyer.user.email);

    const quote = await call(token, 'post', '/orders/checkout/quote', { shipping_address_id: buyer.address.id });
    expect(quote.status).toBe(400);
    expect(quote.body.message).toBe(`${shop.product.name} is no longer available. Remove it from your cart to check out.`);

    const checkout = await call(token, 'post', '/orders/checkout/from-cart', {
      idempotency_key: randomUUID(), shipping_address_id: buyer.address.id,
    });
    expect(checkout.status).toBe(400);
    expect(checkout.body.message).toMatch(/no longer available/);

    // Removing the line clears it
    const [line] = await linesOf(buyer.customer.id);
    const removed = await call(token, 'delete', `/cart/items/${line.id}`);
    expect(removed.status).toBeLessThan(300);
    expect(await linesOf(buyer.customer.id)).toHaveLength(0);
  });
});
