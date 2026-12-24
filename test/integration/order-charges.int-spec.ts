/**
 * Fee, tax & settlement work, phase 1: every order records each part of its
 * money (VAT rate and amount per line, who bore the platform fee, the
 * vendor's earnings), the ledger credits exactly the recorded earnings, and
 * orders from before these were recorded are valued as they always were.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { deliver, login, paidOrder } from './fixtures';
import { LedgerService } from 'src/modules/money/ledger.service';

describe('order charge breakdown', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  it('records the breakdown on the order and its lines; the ledger credits the recorded earnings', async () => {
    const { order, orders, buyer } = await paidOrder(t, { price: 2499.99, quantity: 3 });
    // 7499.97 + 7.5% VAT (562.50) + delivery; commission 10% of the subtotal
    expect(order.subtotal).toBe('7499.97');
    expect(order.tax_amount).toBe('562.50');
    expect(order.vat_rate).toBe('0.0750');
    expect(order.platform_fee).toBe('750.00');
    expect(order.platform_fee_bearer).toBe('vendor');
    expect(order.customer_fee_amount).toBe('0.00');
    expect(order.service_charge_amount).toBe('0.00');
    const total = Number(order.total_amount);
    expect(Number(order.vendor_earnings)).toBeCloseTo(total - 750, 2);

    const items = await m().OrderItemModel.findAll({ where: { order_id: order.id } });
    expect(items.reduce((a: number, i: any) => a + Number(i.tax_amount), 0)).toBeCloseTo(562.5, 2);

    // The customer sees what they pay, not how it splits
    const token = await login(t.app, buyer.user.email);
    const mine = await http().get(`/api/v1/orders/${order.id}`).set('Authorization', `Bearer ${token}`);
    expect(mine.status).toBe(200);
    for (const k of ['vendor_earnings', 'platform_fee_bearer', 'platform_fee']) expect(mine.body.data).not.toHaveProperty(k);
    expect(mine.body.data.tax_amount).toBe('562.50');

    await deliver(orders, order.id);
    const sale = await m().VendorLedgerEntryModel.findOne({ where: { order_id: order.id, type: 'sale' } });
    expect(sale.amount).toBe(order.vendor_earnings);

    // The checkout session charges exactly the sum of its orders
    const session = await m().CheckoutSessionModel.findByPk(order.checkout_session_id);
    expect(session.total_amount).toBe(order.total_amount);
  });

  it('orders from before the breakdown was recorded credit total − fee, as they always did', async () => {
    const { order, orders } = await paidOrder(t, { price: 1000 });
    // As the migration leaves an older order
    await m().OrderModel.update({ vendor_earnings: null, vat_rate: null }, { where: { id: order.id } });
    await deliver(orders, order.id);
    const sale = await m().VendorLedgerEntryModel.findOne({ where: { order_id: order.id, type: 'sale' } });
    expect(Number(sale.amount)).toBeCloseTo(Number(order.total_amount) - Number(order.platform_fee), 2);
  });

  it('a refund debits the vendor pro rata from the recorded earnings', async () => {
    const { order, orders } = await paidOrder(t, { price: 1000 });
    await deliver(orders, order.id);
    await order.reload();
    const ledger = t.app.get(LedgerService);
    const refund = await m().RefundModel.create({
      order_id: order.id, amount: '500.00', status: 'completed', reason: 'test', currency: 'NGN',
    } as any);
    await t.sequelize.transaction((tx) => ledger.debitRefund(order, refund.id, 500, tx));
    const debit = await m().VendorLedgerEntryModel.findOne({ where: { order_id: order.id, type: 'refund' } });
    const expected = Math.round((50000 * Math.round(Number(order.vendor_earnings) * 100)) / Math.round(Number(order.total_amount) * 100));
    expect(Math.round(Number(debit.amount) * 100)).toBe(-expected);
  });
});
