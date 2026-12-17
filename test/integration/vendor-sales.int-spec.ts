import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, paidOrder } from './fixtures';

describe('vendor stats and sales', () => {
  let t: TestApp;
  const m = () => t.sequelize.models as any;
  const get = (token: string, u: string) =>
    request(t.app.getHttpServer()).get(`/api/v1${u}`).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('money counts only paid orders that stand; counts cover every status', async () => {
    const first = await paidOrder(t, { price: 10000 });
    const shop = first.shop;
    const v = shop.vendor.id;
    const second = await paidOrder(t, { price: 10000, quantity: 2, shop });

    // Unpaid: checked out, never paid.
    const { CartService } = await import('src/modules/storefront/cart/cart.service');
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 5,
    } as any);
    await first.orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());

    // Cancelled by the vendor after payment.
    const cancelled = await paidOrder(t, { price: 10000, quantity: 3, shop });
    const owner = await login(t.app, shop.owner.email);
    const cancel = await request(t.app.getHttpServer())
      .patch(`/api/v1/vendors/${v}/orders/${cancelled.order.id}/cancel`)
      .set('Authorization', `Bearer ${owner}`)
      .send({ reason: 'Out of stock' });
    expect(cancel.status).toBe(200);

    const paid = [first.order, second.order];
    const expected = paid.reduce((n, o) => n + Number(o.amount_paid) - Number(o.amount_refunded), 0);

    const stats = (await get(owner, `/vendors/${v}/orders/stats`)).body.data;
    expect(stats).toMatchObject({
      total_orders: 4,
      sold_orders: 2,
      confirmed: 2,
      pending_payment: 1,
      cancelled: 1,
      ready_for_pickup: 0,
      total_revenue: expected,
      average_order_value: expected / 2,
    });
    expect(stats.platform_fees + stats.net_earnings).toBeCloseTo(expected, 2);
    expect(stats.net_earnings).toBeLessThan(expected);

    const sales = (await get(owner, `/vendors/${v}/orders/sales?days=7`)).body.data;
    expect(sales.daily).toHaveLength(7);
    expect(sales.to).toBe(sales.daily[6].date);
    expect(sales.daily[6]).toMatchObject({ orders: 2, sales: expected });
    expect(sales.totals).toMatchObject({ orders: 2, sales: expected });
    expect(sales.previous).toEqual({ orders: 0, sales: 0 });
    expect(sales.currency).toBe('NGN');
    // 1 + 2 units sold; the cancelled 3 and the unpaid 5 don't count.
    expect(sales.top_products).toEqual([
      expect.objectContaining({ product_id: shop.product.id, quantity: 3 }),
    ]);
  });

  it('paid days are Lagos days, and the period before is reported separately', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const owner = await login(t.app, p.shop.owner.email);
    // Paid 23:30 UTC 9 days ago = 00:30 the next day in Lagos.
    const paidAt = new Date();
    paidAt.setUTCDate(paidAt.getUTCDate() - 9);
    paidAt.setUTCHours(23, 30, 0, 0);
    await m().OrderModel.update({ paid_at: paidAt }, { where: { id: p.order.id } });

    const week = (await get(owner, `/vendors/${v}/orders/sales?days=7`)).body.data;
    expect(week.totals.orders).toBe(0);
    expect(week.previous.orders).toBe(1);

    const month = (await get(owner, `/vendors/${v}/orders/sales?days=30`)).body.data;
    const lagosDay = new Date(paidAt.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(month.daily.find((d: any) => d.orders === 1)?.date).toBe(lagosDay);

    expect((await get(owner, `/vendors/${v}/orders/sales?days=0`)).status).toBe(400);
    expect((await get(owner, `/vendors/${v}/orders/sales?days=400`)).status).toBe(400);
  });

  it('needs order:view on that vendor', async () => {
    const p = await paidOrder(t);
    const v = p.shop.vendor.id;
    const noOrders = await login(t.app, (await makeMember(t.sequelize, v, ['finance:view'])).email);
    expect((await get(noOrders, `/vendors/${v}/orders/sales`)).status).toBe(403);
    expect((await get(noOrders, `/vendors/${v}/orders/stats`)).status).toBe(403);
    const viewer = await login(t.app, (await makeMember(t.sequelize, v, ['order:view'])).email);
    expect((await get(viewer, `/vendors/${v}/orders/sales`)).status).toBe(200);

    const other = await paidOrder(t);
    const otherOwner = await login(t.app, other.shop.owner.email);
    // Not a member: the vendor is not found, as elsewhere.
    expect((await get(otherOwner, `/vendors/${v}/orders/sales`)).status).toBe(404);
  });
});
