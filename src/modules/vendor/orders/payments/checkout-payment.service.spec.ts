jest.mock('nanoid', () => ({ nanoid: () => 'TESTID00' }));

import { BadRequestException } from '@nestjs/common';
import { UniqueConstraintError } from 'sequelize';
import {
  CheckoutPaymentService,
  coversCheckout,
  PaymentOutcome,
} from './checkout-payment.service';
import { PaymentEventModel } from 'src/infrastructure/database/models/payment-event.model';
import { CheckoutSessionModel } from 'src/infrastructure/database/models/checkout-session.model';
import { FlutterwavePaymentProvider } from 'src/infrastructure/payment/providers/flutterwave.provider';
import { PaymentStatusEnum } from 'src/shared';

const REF = 'MKT-20261217-ABCDEFGH';

function tx(over: Partial<any> = {}) {
  return { id: 555, tx_ref: REF, status: 'successful', amount: 10750, currency: 'NGN', ...over };
}

function session(over: Partial<any> = {}) {
  return {
    id: 9,
    checkout_reference: REF,
    total_amount: '10750.00',
    currency: 'NGN',
    payment_status: PaymentStatusEnum.PENDING,
    orders: [],
    ...over,
  };
}

describe('CheckoutPaymentService', () => {
  let flutterwave: jest.Mocked<Pick<FlutterwavePaymentProvider, 'getTransaction'>>;
  let orders: { confirmCheckoutPayment: jest.Mock; handlePaymentFailure: jest.Mock };
  let service: CheckoutPaymentService;
  let event: { processed_at: Date | null; outcome: string | null; update: jest.Mock };
  let current: any;

  beforeEach(() => {
    flutterwave = { getTransaction: jest.fn() } as any;
    orders = { confirmCheckoutPayment: jest.fn(), handlePaymentFailure: jest.fn() };
    service = new CheckoutPaymentService(flutterwave as any, orders as any);

    event = {
      processed_at: null,
      outcome: null,
      update: jest.fn(async function (this: any, v: any) { Object.assign(event, v); }),
    };
    jest.spyOn(PaymentEventModel, 'create').mockResolvedValue(event as any);
    current = session();
    jest.spyOn(CheckoutSessionModel, 'findOne').mockImplementation(async () => current);
  });
  afterEach(() => jest.restoreAllMocks());

  it('confirms when Flutterwave says successful and the amount covers the checkout', async () => {
    const res = await service.apply(tx() as any, 'webhook');
    expect(orders.confirmCheckoutPayment).toHaveBeenCalledWith(9, '555', 'flutterwave', expect.any(Object));
    expect(res.outcome).toBe(PaymentOutcome.CONFIRMED);
    expect(event.processed_at).toBeInstanceOf(Date);
  });

  it('does not confirm an underpayment', async () => {
    const res = await service.apply(tx({ amount: 100 }) as any, 'webhook');
    expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
    expect(res.outcome).toBe(PaymentOutcome.AMOUNT_MISMATCH);
  });

  it('does not confirm a payment in another currency', async () => {
    const res = await service.apply(tx({ currency: 'USD' }) as any, 'webhook');
    expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
    expect(res.outcome).toBe(PaymentOutcome.AMOUNT_MISMATCH);
  });

  it('flags a payment for a checkout that already failed or expired', async () => {
    current = session({ payment_status: PaymentStatusEnum.EXPIRED });
    const res = await service.apply(tx() as any, 'webhook');
    expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
    expect(res.outcome).toBe(PaymentOutcome.PAID_AFTER_CLOSE);
  });

  it('marks an open checkout failed when Flutterwave says failed', async () => {
    const res = await service.apply(tx({ status: 'failed' }) as any, 'webhook');
    expect(orders.handlePaymentFailure).toHaveBeenCalledWith(9, expect.any(String), 'provider_failed');
    expect(res.outcome).toBe(PaymentOutcome.FAILED);
  });

  it('matches retry tx_refs to their checkout', async () => {
    await service.apply(tx({ tx_ref: `${REF}-R2` }) as any, 'webhook');
    expect(CheckoutSessionModel.findOne).toHaveBeenCalledWith({ where: { checkout_reference: REF } });
    expect(orders.confirmCheckoutPayment).toHaveBeenCalled();
  });

  it('records unknown references without touching orders', async () => {
    current = null;
    const res = await service.apply(tx() as any, 'webhook');
    expect(res.outcome).toBe(PaymentOutcome.UNKNOWN_REFERENCE);
    expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
  });

  it('processes a repeated event only once', async () => {
    const processed = { processed_at: new Date(), outcome: PaymentOutcome.CONFIRMED, update: jest.fn() };
    (PaymentEventModel.create as jest.Mock).mockRejectedValue(new UniqueConstraintError({}));
    jest.spyOn(PaymentEventModel, 'findOne').mockResolvedValue(processed as any);
    const res = await service.apply(tx() as any, 'webhook');
    expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
    expect(res.outcome).toBe(PaymentOutcome.CONFIRMED);
  });

  it('leaves the event unprocessed when confirming fails, so a retry runs again', async () => {
    orders.confirmCheckoutPayment.mockRejectedValue(new Error('db down'));
    await expect(service.apply(tx() as any, 'webhook')).rejects.toThrow('db down');
    expect(event.processed_at).toBeNull();
  });

  describe('redirect', () => {
    it('never fails a checkout on a client-reported cancel', async () => {
      const res = await service.handleRedirect({ tx_ref: REF });
      expect(flutterwave.getTransaction).not.toHaveBeenCalled();
      expect(orders.handlePaymentFailure).not.toHaveBeenCalled();
      expect(res.payment_status).toBe(PaymentStatusEnum.PENDING);
    });

    it('rejects a transaction id that belongs to another checkout', async () => {
      flutterwave.getTransaction.mockResolvedValue(tx({ tx_ref: 'MKT-20261217-ZZZZZZZZ' }) as any);
      await expect(service.handleRedirect({ tx_ref: REF, transaction_id: '555' })).rejects.toBeInstanceOf(BadRequestException);
      expect(orders.confirmCheckoutPayment).not.toHaveBeenCalled();
    });
  });
});

describe('coversCheckout', () => {
  it('compares in minor units', () => {
    expect(coversCheckout({ amount: 10750, currency: 'NGN' }, { total_amount: '10750.00', currency: 'NGN' } as any)).toBe(true);
    expect(coversCheckout({ amount: 10749.99, currency: 'NGN' }, { total_amount: '10750.00', currency: 'NGN' } as any)).toBe(false);
    expect(coversCheckout({ amount: 10750, currency: 'ngn' }, { total_amount: '10750.00', currency: 'NGN' } as any)).toBe(true);
  });
  it('never covers a zero or invalid total', () => {
    expect(coversCheckout({ amount: 0, currency: 'NGN' }, { total_amount: '0.00', currency: 'NGN' } as any)).toBe(false);
  });
});
