import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { AppointmentService } from 'src/modules/bookings/appointment.service';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeMember, makeService } from './fixtures';

describe('appointments: after a booking is paid', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  /** A paid booking for a service, `days` ahead at `time`. */
  async function booked(opts: { days?: number; time?: string; cutoff?: number; withGoods?: boolean } = {}) {
    const shop = await makeService(t.sequelize, { price: 8000 });
    if (opts.cutoff !== undefined) await shop.store.update({ booking_cancel_cutoff_hours: opts.cutoff });
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);
    const add = await http().post('/api/v1/cart').set('Authorization', `Bearer ${token}`).send({
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
      booking_date: lagosDate(opts.days ?? 3), start_time: opts.time ?? '10:00',
    });
    expect(add.status).toBe(201);
    const orders = t.app.get(OrderService);
    const { orders: created } = await orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    expect(created).toHaveLength(1);
    await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
    const order = await m().OrderModel.findByPk(created[0].id);
    const booking = await m().ServiceBookingModel.findOne({ where: { customer_id: buyer.customer.id } });
    const owner = await login(t.app, shop.owner.email);
    const vendor = (path: string, body: any = {}, tok = owner) =>
      http().post(`/api/v1/vendors/${shop.vendor.id}/bookings/${booking.id}/${path}`).set('Authorization', `Bearer ${tok}`).send(body);
    return { shop, buyer, token, order, booking, owner, vendor, orders };
  }

  async function codeFor(email: string): Promise<string> {
    await t.app.get(NotificationService).sweep();
    const match = t.mail.to(email).map((x) => x.text).reverse().map((x) => x.match(/handover code: (\d{6})/)).find(Boolean);
    expect(match).toBeTruthy();
    return match![1];
  }
  const moveTo = (booking: any, days: number) => booking.update({ booking_date: lagosDate(days) });

  it('payment confirms the booking and emails the time and a code', async () => {
    const b = await booked({ time: '11:00' });
    expect(b.order.fulfillment_mode).toBe('appointment');
    expect(b.order.status).toBe('confirmed');
    await b.booking.reload();
    expect(b.booking.status).toBe('confirmed');
    const code = await codeFor(b.buyer.user.email);
    const mail = t.mail.to(b.buyer.user.email).find((x) => x.subject.startsWith('Booked:'))!;
    expect(mail.text).toContain(`${lagosDate(3)}, 11:00–12:00`);
    expect(mail.subject).toContain(`Booked: ${b.shop.product.name} on`);
    expect(code).toMatch(/^\d{6}$/);

    const mine = await http().get('/api/v1/orders').set('Authorization', `Bearer ${b.token}`);
    expect(mine.body.data.orders[0].items[0].service_booking).toMatchObject({ booking_date: lagosDate(3), start_time: '11:00:00', status: 'confirmed' });
    const detail = await http().get(`/api/v1/orders/${b.order.id}`).set('Authorization', `Bearer ${b.token}`);
    expect(detail.body.data.items[0].service_booking).toMatchObject({ status: 'confirmed' });

    const list = await http().get(`/api/v1/vendors/${b.shop.vendor.id}/bookings?date=${lagosDate(3)}`).set('Authorization', `Bearer ${b.owner}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([
      expect.objectContaining({ id: b.booking.id, status: 'confirmed', start_time: '11:00', service: b.shop.product.name, order: expect.objectContaining({ id: b.order.id }) }),
    ]);
  });

  it('a service booked with goods gets its own order', async () => {
    const shop = await makeService(t.sequelize);
    const buyer = await makeCustomer(t.sequelize);
    const token = await login(t.app, buyer.user.email);
    const { CartService } = await import('src/modules/storefront/cart/cart.service');
    // A physical product from the same store.
    const goods = await m().ProductModel.create({
      name: 'Shampoo', slug: `shampoo-${Date.now()}`, store_id: shop.store.id, vendor_id: shop.vendor.id,
      status: 'published', product_type: 'simple', is_active: true,
    }, { validate: false });
    const gv = await m().ProductVariantModel.create({ product_id: goods.id, vendor_id: shop.vendor.id, store_id: shop.store.id, sku: `SH-${Date.now()}`, price: 2000, weight: 1 }, { validate: false });
    await m().InventoryModel.create({ variant_id: gv.id, store_id: shop.store.id, stock_quantity: 10, reserved_quantity: 0 }, { validate: false });
    await t.app.get(CartService).addToCart(buyer.customer.id, { product_id: goods.id, product_variant_id: gv.id, store_id: shop.store.id, quantity: 1 } as any);
    expect((await http().post('/api/v1/cart').set('Authorization', `Bearer ${token}`).send({
      product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
      booking_date: lagosDate(2), start_time: '09:00',
    })).status).toBe(201);
    const { orders } = await t.app.get(OrderService).createCheckoutFromCart(buyer.customer.id, buyer.address.id, randomUUID());
    expect(orders.map((o: any) => o.fulfillment_mode).sort()).toEqual(['appointment', 'delivery']);
  });

  it('check-in needs the code and the day; then complete pays the vendor', async () => {
    const b = await booked();
    const code = await codeFor(b.buyer.user.email);
    expect((await b.vendor('check-in', { code })).status).toBe(400); // not today
    await moveTo(b.booking, 0);

    expect((await b.vendor('complete')).status).toBe(400); // not checked in
    expect((await b.vendor('check-in', { code: code === '000000' ? '111111' : '000000' })).status).toBe(400);
    // Generic order endpoints can't skip check-in.
    expect((await b.orders.completeOrder(b.order.id, { by: 'admin', actorId: null }).catch((e: any) => e.status))).toBe(400);
    expect((await b.orders.fulfillOrder(b.order.id).catch((e: any) => e.status))).toBe(400);

    const viewer = await login(t.app, (await makeMember(t.sequelize, b.shop.vendor.id, ['order:view'])).email);
    expect((await b.vendor('check-in', { code }, viewer)).status).toBe(403);
    const other = await makeService(t.sequelize);
    const otherOwner = await login(t.app, other.owner.email);
    expect((await http().post(`/api/v1/vendors/${other.vendor.id}/bookings/${b.booking.id}/check-in`).set('Authorization', `Bearer ${otherOwner}`).send({ code })).status).toBe(404);

    const inRes = await b.vendor('check-in', { code });
    expect(inRes.status).toBe(201);
    expect(inRes.body.data).toMatchObject({ status: 'in_progress', order: { status: 'processing' } });
    expect(inRes.body.data.checked_in_at).toBeTruthy();
    // Checked in: the customer can no longer cancel.
    expect((await http().patch(`/api/v1/orders/${b.order.id}/cancel`).set('Authorization', `Bearer ${b.token}`).send({})).status).toBe(400);

    const done = await b.vendor('complete');
    expect(done.status).toBe(201);
    expect(done.body.data).toMatchObject({ status: 'completed', order: { status: 'completed' } });
    expect(await m().VendorLedgerEntryModel.count({ where: { order_id: b.order.id } })).toBeGreaterThan(0);
  });

  it('no-show only after the slot; the vendor keeps the money', async () => {
    const b = await booked();
    expect((await b.vendor('no-show')).status).toBe(400); // still ahead
    await moveTo(b.booking, -1);
    const res = await b.vendor('no-show');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'no_show', order: { status: 'completed' } });
    expect(await m().RefundModel.count({ where: { order_id: b.order.id } })).toBe(0);
    expect(await m().VendorLedgerEntryModel.count({ where: { order_id: b.order.id } })).toBeGreaterThan(0);
  });

  it('customers cancel with a refund before the store cutoff, not after', async () => {
    const early = await booked({ days: 3, cutoff: 24 });
    const res = await http().patch(`/api/v1/orders/${early.order.id}/cancel`).set('Authorization', `Bearer ${early.token}`).send({ reason: 'Changed plans' });
    expect(res.status).toBe(200);
    await early.booking.reload();
    expect(early.booking).toMatchObject({ status: 'cancelled', cancel_reason: 'Changed plans' });
    expect(await m().RefundModel.findOne({ where: { order_id: early.order.id } })).toMatchObject({ status: 'pending', amount: early.order.amount_paid });
    // The slot is free again.
    const slots = await http().get(`/api/v1/stores/${early.shop.store.id}/services/${early.shop.variant.id}/slots?date=${lagosDate(3)}`);
    expect(slots.body.data.slots.map((s: any) => s.start_time)).toContain('10:00');

    const late = await booked({ days: 3, cutoff: 24 * 5 });
    const refused = await http().patch(`/api/v1/orders/${late.order.id}/cancel`).set('Authorization', `Bearer ${late.token}`).send({});
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/120 hour/);
    // The vendor can still cancel, with a full refund.
    const byVendor = await http().patch(`/api/v1/vendors/${late.shop.vendor.id}/orders/${late.order.id}/cancel`)
      .set('Authorization', `Bearer ${late.owner}`).send({ reason: 'Stylist sick' });
    expect(byVendor.status).toBe(200);
    expect(await m().RefundModel.findOne({ where: { order_id: late.order.id } })).toMatchObject({ amount: late.order.amount_paid });
    await late.booking.reload();
    expect(late.booking.status).toBe('cancelled');
  });

  it('customers can resend the code; reminders go out once, a day ahead', async () => {
    const b = await booked({ days: 1, time: '16:00' });
    await codeFor(b.buyer.user.email);
    await b.order.update({ handover_code_sent_at: new Date(Date.now() - 120_000) });
    expect((await http().post(`/api/v1/orders/${b.order.id}/handover-code`).set('Authorization', `Bearer ${b.token}`)).status).toBeLessThan(300);

    const appts = t.app.get(AppointmentService);
    // Just booked: no reminder yet (the confirmation just went out).
    expect(await appts.sendReminders()).toBe(0);
    // 16:00 tomorrow is within 24h only from after 16:00 today; check from 17:00 Lagos today.
    const fivePmToday = new Date(`${lagosDate(0)}T16:00:00Z`);
    // Booked two hours before that check time (not before the wall clock), so
    // the test passes whatever time of day it runs.
    await m().ServiceBookingModel.update({ created_at: new Date(fivePmToday.getTime() - 2 * 3_600_000) }, { where: { id: b.booking.id }, silent: true });
    expect(await appts.sendReminders(fivePmToday)).toBe(1);
    expect(await appts.sendReminders(fivePmToday)).toBe(0);
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(b.buyer.user.email).some((x) => x.subject.startsWith('Reminder:'))).toBe(true);
  });
});
