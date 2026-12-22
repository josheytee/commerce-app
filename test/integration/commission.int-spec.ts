import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';

describe('commission', () => {
  let t: TestApp;
  let adminToken: string;
  beforeAll(async () => {
    t = await startTestApp();
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    adminToken = await login(t.app, admin.user.email);
  });
  afterAll(async () => {
    delete process.env.PLATFORM_ADMIN_USER_IDS;
    delete process.env.PLATFORM_COMMISSION_RATE;
    await t?.close();
  });

  async function orderFrom(shop: Awaited<ReturnType<typeof makeProduct>>) {
    const buyer = await makeCustomer(t.sequelize);
    await t.app.get(CartService).addToCart(buyer.customer.id, {
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 2,
    } as any);
    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    return orders[0];
  }

  it('uses the platform rate, a vendor rate when set, and freezes it on the order', async () => {
    const shop = await makeProduct(t.sequelize, { price: 10000, stock: 50 });

    process.env.PLATFORM_COMMISSION_RATE = '0.12';
    const first = await orderFrom(shop);
    expect(first).toMatchObject({ subtotal: '20000.00', platform_fee: '2400.00' });
    expect(Number(first.commission_rate)).toBe(0.12);

    const set = await request(t.app.getHttpServer())
      .patch(`/api/v1/admin/vendors/${shop.vendor.id}/commission`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rate: 0.05, reason: 'Launch partner' });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ commission_rate: 0.05, effective_rate: 0.05 });

    const second = await orderFrom(shop);
    expect(second.platform_fee).toBe('1000.00');
    await first.reload();
    expect(first.platform_fee).toBe('2400.00');

    const reset = await request(t.app.getHttpServer())
      .patch(`/api/v1/admin/vendors/${shop.vendor.id}/commission`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rate: null });
    expect(reset.body.data).toMatchObject({ commission_rate: null, effective_rate: 0.12 });

    const bad = await request(t.app.getHttpServer())
      .patch(`/api/v1/admin/vendors/${shop.vendor.id}/commission`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rate: 1.5 });
    expect(bad.status).toBe(400);
  });
});
