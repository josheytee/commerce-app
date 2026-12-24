// src/infrastructure/payment/providers/flutterwave.provider.ts
import { Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import fetch from 'node-fetch';

export interface InitializePaymentInput {
  /** Our reference for this payment; Flutterwave returns it as tx_ref. */
  txRef: string;
  amount: number;
  currency: string;
  redirectUrl: string;
  customer: { email: string; phone?: string; name?: string };
  meta?: Record<string, string | number>;
}

/** The fields of a Flutterwave transaction we rely on. */
export interface FlutterwaveTransaction {
  id: number;
  tx_ref: string;
  flw_ref?: string;
  status: 'successful' | 'failed' | 'pending' | string;
  amount: number;
  charged_amount?: number;
  currency: string;
  payment_type?: string;
  created_at?: string;
}

export interface FlutterwaveBank {
  code: string;
  name: string;
}

export interface CreateTransferInput {
  /** Our unique reference; Flutterwave refuses a repeated one. */
  reference: string;
  amount: number;
  currency: string;
  bankCode: string;
  accountNumber: string;
  narration: string;
}

/** The fields of a Flutterwave transfer we rely on. */
export interface FlutterwaveTransfer {
  id: number;
  reference: string;
  /** NEW, PENDING, SUCCESSFUL or FAILED. */
  status: string;
  amount: number;
  currency: string;
  /** The provider's charge for the transfer, when it reports one. */
  fee?: number;
  complete_message?: string;
}

/** The fields of a Flutterwave refund we rely on. */
export interface FlutterwaveRefund {
  id: number;
  /** completed, pending (or another provider status); lower-cased. */
  status: string;
  amount: number;
}

export class PaymentProviderError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

/**
 * Flutterwave v3 API client. It never decides whether an order is paid:
 * it only reports what Flutterwave says about a transaction.
 *
 * Env: FLUTTERWAVE_SECRET_KEY (API), FLUTTERWAVE_SECRET_HASH (webhook
 * `verif-hash` header, set in the Flutterwave dashboard).
 */
@Injectable()
export class FlutterwavePaymentProvider {
  private readonly logger = new Logger(FlutterwavePaymentProvider.name);
  private readonly baseUrl = 'https://api.flutterwave.com/v3';

  private get secretKey(): string {
    const key = process.env.FLUTTERWAVE_SECRET_KEY;
    if (!key) throw new PaymentProviderError('FLUTTERWAVE_SECRET_KEY is not set');
    return key;
  }

  /** Create a hosted payment page; returns its URL. */
  async initializePayment(input: InitializePaymentInput): Promise<string> {
    const body = await this.request('POST', '/payments', {
      tx_ref: input.txRef,
      amount: input.amount,
      currency: input.currency,
      redirect_url: input.redirectUrl,
      customer: {
        email: input.customer.email,
        phonenumber: input.customer.phone,
        name: input.customer.name,
      },
      meta: input.meta,
    });

    const link = body?.data?.link;
    if (typeof link !== 'string' || !link) {
      throw new PaymentProviderError('Flutterwave returned no payment link');
    }
    return link;
  }

  /** Look a transaction up by Flutterwave's transaction id. */
  async getTransaction(transactionId: string | number): Promise<FlutterwaveTransaction> {
    const id = String(transactionId);
    if (!/^\d+$/.test(id)) {
      throw new PaymentProviderError('Invalid Flutterwave transaction id');
    }
    const body = await this.request('GET', `/transactions/${id}/verify`);
    return this.toTransaction(body?.data);
  }

  /** Look a transaction up by our tx_ref. */
  async getTransactionByReference(txRef: string): Promise<FlutterwaveTransaction> {
    const body = await this.request(
      'GET',
      `/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`,
    );
    return this.toTransaction(body?.data);
  }

  /**
   * Like getTransactionByReference, but null when Flutterwave has no
   * transaction for that tx_ref (the customer never paid). Network and
   * server errors still throw, so "unknown" is never read as "unpaid".
   */
  async findTransactionByReference(txRef: string): Promise<FlutterwaveTransaction | null> {
    try {
      return await this.getTransactionByReference(txRef);
    } catch (error) {
      if (
        error instanceof PaymentProviderError &&
        (error.httpStatus === 400 || error.httpStatus === 404)
      ) {
        return null;
      }
      throw error;
    }
  }

  /** Banks Flutterwave can pay out to in a country (ISO code, e.g. NG). */
  async listBanks(country = 'NG'): Promise<FlutterwaveBank[]> {
    const body = await this.request('GET', `/banks/${encodeURIComponent(country)}`);
    return (body?.data ?? [])
      .filter((b: any) => b?.code && b?.name)
      .map((b: any) => ({ code: String(b.code), name: String(b.name) }));
  }

  /**
   * The account holder's name for a bank account, or null when the bank
   * reports no such account. Server errors still throw.
   */
  async resolveAccount(accountNumber: string, bankCode: string): Promise<string | null> {
    try {
      const body = await this.request('POST', '/accounts/resolve', {
        account_number: accountNumber,
        account_bank: bankCode,
      });
      const name = body?.data?.account_name;
      return name ? String(name) : null;
    } catch (error) {
      if (error instanceof PaymentProviderError && error.httpStatus !== undefined && error.httpStatus < 500) {
        return null;
      }
      throw error;
    }
  }

  /** Refund part or all of a successful charge (our payment_reference). */
  async refundTransaction(transactionId: string | number, amount: number): Promise<FlutterwaveRefund> {
    const id = String(transactionId);
    if (!/^\d{1,20}$/.test(id)) throw new PaymentProviderError('Invalid transaction id', 400);
    const body = await this.request('POST', `/transactions/${id}/refund`, { amount });
    return this.toRefund(body?.data);
  }

  async getRefund(refundId: string | number): Promise<FlutterwaveRefund> {
    const id = String(refundId);
    if (!/^\d{1,20}$/.test(id)) throw new PaymentProviderError('Invalid refund id', 400);
    const body = await this.request('GET', `/refunds/${id}`);
    return this.toRefund(body?.data);
  }

  private toRefund(data: any): FlutterwaveRefund {
    if (!data || data.id === undefined) throw new PaymentProviderError('Flutterwave returned no refund');
    return {
      id: Number(data.id),
      status: String(data.status ?? '').toLowerCase(),
      amount: Number(data.amount_refunded ?? data.amount),
    };
  }

  /** Send money to a bank account. Settles later (webhook transfer.completed). */
  async createTransfer(input: CreateTransferInput): Promise<FlutterwaveTransfer> {
    const body = await this.request('POST', '/transfers', {
      account_bank: input.bankCode,
      account_number: input.accountNumber,
      amount: input.amount,
      currency: input.currency,
      narration: input.narration,
      reference: input.reference,
      debit_currency: input.currency,
    });
    return this.toTransfer(body?.data);
  }

  async getTransfer(id: string | number): Promise<FlutterwaveTransfer> {
    const transferId = String(id);
    if (!/^\d{1,20}$/.test(transferId)) throw new PaymentProviderError('Invalid transfer id', 400);
    const body = await this.request('GET', `/transfers/${transferId}`);
    return this.toTransfer(body?.data);
  }

  private toTransfer(data: any): FlutterwaveTransfer {
    if (!data || data.id === undefined) throw new PaymentProviderError('Flutterwave returned no transfer');
    return {
      id: Number(data.id),
      reference: String(data.reference ?? ''),
      status: String(data.status ?? '').toUpperCase(),
      amount: Number(data.amount),
      currency: String(data.currency ?? '').toUpperCase(),
      fee: data.fee === undefined || data.fee === null || !Number.isFinite(Number(data.fee)) ? undefined : Number(data.fee),
      complete_message: data.complete_message ?? undefined,
    };
  }

  /** Check a webhook's `verif-hash` header against FLUTTERWAVE_SECRET_HASH. */
  isValidWebhookSignature(header: string | string[] | undefined): boolean {
    const expected = process.env.FLUTTERWAVE_SECRET_HASH;
    if (!expected || typeof header !== 'string') return false;
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private toTransaction(data: any): FlutterwaveTransaction {
    if (!data || data.id === undefined || !data.tx_ref) {
      throw new PaymentProviderError('Flutterwave returned no transaction');
    }
    return {
      id: Number(data.id),
      tx_ref: String(data.tx_ref),
      flw_ref: data.flw_ref,
      status: String(data.status ?? '').toLowerCase(),
      amount: Number(data.amount),
      charged_amount: data.charged_amount !== undefined ? Number(data.charged_amount) : undefined,
      currency: String(data.currency ?? '').toUpperCase(),
      payment_type: data.payment_type,
      created_at: data.created_at,
    };
  }

  private async request(method: 'GET' | 'POST', path: string, payload?: unknown): Promise<any> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });

    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // fall through with body = null
    }

    if (!response.ok || body?.status === 'error') {
      // Log the provider message, never the request (it carries the key).
      this.logger.warn(
        `Flutterwave ${method} ${path.split('?')[0]} failed: ${response.status} ${body?.message ?? ''}`,
      );
      throw new PaymentProviderError(
        `Flutterwave request failed (${response.status})`,
        response.status,
      );
    }
    return body;
  }
}
