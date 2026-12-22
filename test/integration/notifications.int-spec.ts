import * as request from 'supertest';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, makeProduct, paidOrder } from './fixtures';

describe('email notifications', () => {
  let t: TestApp;
  let notify: NotificationService;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    notify = t.app.get(NotificationService);
  });
  afterAll(async () => t?.close());
  beforeEach(() => {
    t.mail.sent = [];
  });

  it('emails the customer and the vendor when an order is paid, once', async () => {
    const { order, shop, buyer, tx } = await paidOrder(t, { price: 7500, quantity: 2 });
    // The same webhook again queues nothing new.
    const { CheckoutPaymentService } = await import('src/modules/vendor/orders/payments/checkout-payment.service');
    await t.app.get(CheckoutPaymentService).handleWebhook(tx.id);

    expect(t.mail.sent).toHaveLength(0); // nothing leaves until the sweep
    expect(await notify.sweep()).toEqual({ sent: 2, failed: 0 });
    expect(await notify.sweep()).toEqual({ sent: 0, failed: 0 });

    const toBuyer = t.mail.to(buyer.user.email);
    expect(toBuyer).toHaveLength(1);
    expect(toBuyer[0].subject).toContain(`Order ${order.order_reference} confirmed`);
    expect(toBuyer[0].text).toContain(`2 × ${shop.product.name}`);
    expect(toBuyer[0].text).toContain('₦15,000.00');
    const toVendor = t.mail.to(shop.owner.email);
    expect(toVendor).toHaveLength(1);
    expect(toVendor[0].subject).toContain(`New order ${order.order_reference}`);
  });

  it('tells the customer as the order moves', async () => {
    const { order, orders, buyer } = await paidOrder(t);
    await notify.sweep();
    t.mail.sent = [];
    await deliver(orders, order.id);
    await notify.sweep();
    const subjects = t.mail.to(buyer.user.email).map((x) => x.subject);
    expect(subjects).toEqual([
      expect.stringContaining('is on its way'),
      expect.stringContaining('delivered'),
    ]);
    expect(t.mail.to(buyer.user.email)[0].text).toContain('TRK-1');
  });

  it('sends nothing for a change that rolls back', async () => {
    const before = await m().NotificationModel.count();
    await expect(
      t.sequelize.transaction(async (tr) => {
        await notify.enqueue({ to: 'x@example.test', template: 'order.delivered', data: {} }, tr);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await m().NotificationModel.count()).toBe(before);
  });

  it('retries with backoff, then gives up', async () => {
    await notify.enqueue({ to: 'retry@example.test', template: 'order.delivered', data: { order_reference: 'R1' } });
    t.mail.failNext = 1;
    expect(await notify.sweep()).toEqual({ sent: 0, failed: 1 });
    const row = await m().NotificationModel.findOne({ where: { recipient: 'retry@example.test' } });
    expect(row).toMatchObject({ status: 'pending', attempts: 1, last_error: 'SMTP down' });
    expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect(await notify.sweep()).toEqual({ sent: 0, failed: 0 }); // not due yet

    await row.update({ next_attempt_at: new Date(Date.now() - 1000) });
    expect(await notify.sweep()).toEqual({ sent: 1, failed: 0 });
    expect(t.mail.to('retry@example.test')).toHaveLength(1);

    await notify.enqueue({ to: 'never@example.test', template: 'order.delivered', data: {} });
    t.mail.failNext = 100;
    for (let i = 0; i < 6; i++) {
      await m().NotificationModel.update({ next_attempt_at: new Date(0) }, { where: { recipient: 'never@example.test' } });
      await notify.sweep();
    }
    t.mail.failNext = 0;
    const dead = await m().NotificationModel.findOne({ where: { recipient: 'never@example.test' } });
    expect(dead).toMatchObject({ status: 'failed', attempts: 6 });
  });

  it('emails the vendor about verification decisions', async () => {
    const admin = await makeCustomer(t.sequelize);
    process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
    try {
      const token = await login(t.app, admin.user.email);
      const shop = await makeProduct(t.sequelize);
      await shop.vendor.update({ status: 'pending' });
      const res = await request(t.app.getHttpServer())
        .post(`/api/v1/admin/vendors/${shop.vendor.id}/reject`)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: 'CAC certificate unreadable' });
      expect(res.status).toBeLessThan(300);
      await notify.sweep();
      const [mail] = t.mail.to(shop.owner.email);
      expect(mail.subject).toContain('was not verified');
      expect(mail.text).toContain('CAC certificate unreadable');
    } finally {
      delete process.env.PLATFORM_ADMIN_USER_IDS;
    }
  });
});
