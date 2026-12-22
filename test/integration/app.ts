/**
 * Boots the real AppModule against a throwaway database (see test-db.ts)
 * with the schema built by the migrations (global-setup.js). Flutterwave is replaced by a fake
 * that records payment pages and returns transactions the test defines.
 */
import 'dotenv/config';
import { INestApplication } from '@nestjs/common';
import { Sequelize } from 'sequelize-typescript';
import { createTestDb, TestDb } from './test-db';

/** Records emails instead of sending them. */
export class FakeMail {
  sent: Array<{ to: string; subject: string; text: string; html: string }> = [];
  failNext = 0;
  async send(m: any) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('SMTP down');
    }
    this.sent.push(m);
  }
  to(address: string) {
    return this.sent.filter((m) => m.to === address);
  }
}

export class FakeFlutterwave {
  pages: Array<{ txRef: string; amount: number; currency: string }> = [];
  transactions = new Map<string, any>();
  private nextId = 1000;

  async initializePayment(input: any): Promise<string> {
    this.pages.push({ txRef: input.txRef, amount: input.amount, currency: input.currency });
    return `https://checkout.example/pay/${input.txRef}`;
  }
  async getTransaction(id: string | number) {
    const tx = [...this.transactions.values()].find((t) => String(t.id) === String(id));
    if (!tx) throw new Error('not found');
    return tx;
  }
  async getTransactionByReference(txRef: string) {
    const tx = this.transactions.get(txRef);
    if (!tx) throw new Error('not found');
    return tx;
  }
  async findTransactionByReference(txRef: string) {
    return this.transactions.get(txRef) ?? null;
  }
  banks = [
    { code: '044', name: 'Access Bank' },
    { code: '058', name: 'GTBank' },
  ];
  /** account number -> holder name; anything else does not resolve. */
  accounts = new Map<string, string>([['0123456789', 'ADA LOVELACE STORES']]);
  async listBanks() {
    return this.banks;
  }
  async resolveAccount(accountNumber: string, bankCode: string) {
    if (!this.banks.some((b) => b.code === bankCode)) return null;
    return this.accounts.get(accountNumber) ?? null;
  }
  refunds: any[] = [];
  /** Status Flutterwave reports for new refunds. */
  refundStatus = 'completed';
  failNextRefund: Error | null = null;
  async refundTransaction(transactionId: string | number, amount: number) {
    if (this.failNextRefund) {
      const e = this.failNextRefund;
      this.failNextRefund = null;
      throw e;
    }
    const refund = { id: 7000 + this.refunds.length, status: this.refundStatus, amount, transactionId: String(transactionId) };
    this.refunds.push(refund);
    return { ...refund };
  }
  async getRefund(id: string | number) {
    const r = this.refunds.find((x) => String(x.id) === String(id));
    if (!r) throw new Error('not found');
    return { ...r };
  }
  transfers: any[] = [];
  /** Set to make the next createTransfer throw (e.g. a PaymentProviderError). */
  failNextTransfer: Error | null = null;
  async createTransfer(input: any) {
    if (this.failNextTransfer) {
      const e = this.failNextTransfer;
      this.failNextTransfer = null;
      throw e;
    }
    const transfer = {
      id: 5000 + this.transfers.length, reference: input.reference, status: 'NEW',
      amount: input.amount, currency: input.currency, input,
    };
    this.transfers.push(transfer);
    return { ...transfer };
  }
  async getTransfer(id: string | number) {
    const tr = this.transfers.find((x) => String(x.id) === String(id));
    if (!tr) throw new Error('not found');
    return { ...tr };
  }
  /** Settle the latest transfer as Flutterwave would. */
  settleTransfer(status: 'SUCCESSFUL' | 'FAILED', message = 'Transaction was successful') {
    const tr = this.transfers[this.transfers.length - 1];
    tr.status = status;
    tr.complete_message = message;
    return tr;
  }
  isValidWebhookSignature() {
    return true;
  }
  /** Record a transaction for the latest payment page. */
  pay(status: 'successful' | 'failed', overrides: Partial<any> = {}) {
    const page = this.pages[this.pages.length - 1];
    const tx = {
      id: this.nextId++,
      tx_ref: page.txRef,
      flw_ref: `FLW-${page.txRef}`,
      status,
      amount: page.amount,
      charged_amount: page.amount,
      currency: page.currency,
      payment_type: 'card',
      created_at: new Date().toISOString(),
      ...overrides,
    };
    this.transactions.set(tx.tx_ref, tx);
    return tx;
  }
}

export interface TestApp {
  app: INestApplication;
  sequelize: Sequelize;
  flutterwave: FakeFlutterwave;
  mail: FakeMail;
  close(): Promise<void>;
}

/**
 * schema 'models' builds the schema with sequelize.sync() instead; only the
 * migrations-vs-models check uses it.
 */
export async function startTestApp(opts: { schema?: 'migrations' | 'models' } = {}): Promise<TestApp> {
  process.env.NODE_ENV = 'test';
  process.env.CHECKOUT_SWEEP_INTERVAL_MS = '0';
  process.env.APP_URL ||= 'http://storefront.test';
  // Generous limits so suites aren't throttled; rate-limit tests lower them.
  process.env.RATE_LIMIT_PER_MINUTE = '100000';
  process.env.API_CLIENT_RATE_LIMIT_PER_MINUTE = '100000';
  process.env.SENSITIVE_RATE_LIMIT_PER_MINUTE = '100000';
  process.env.MEDIA_STORAGE = 'local';
  process.env.MEDIA_LOCAL_DIR = require('fs').mkdtempSync(
    require('path').join(require('os').tmpdir(), 'ojalanta-it-uploads-'),
  );
  process.env.PRIVATE_FILES_DIR = require('fs').mkdtempSync(
    require('path').join(require('os').tmpdir(), 'ojalanta-it-private-'),
  );
  delete process.env.S3_PRIVATE_BUCKET;
  const db: TestDb = await createTestDb({ empty: opts.schema === 'models' });
  try {
    return await boot(db, opts.schema === 'models');
  } catch (error) {
    await db.drop();
    throw error;
  }
}

async function boot(db: TestDb, sync = false): Promise<TestApp> {
  const { Test } = await import('@nestjs/testing');
  const { AppModule } = await import('src/app.module');
  const { MailTransport } = await import('src/modules/notifications/mail-transport');
  const { FlutterwavePaymentProvider } = await import(
    'src/infrastructure/payment/providers/flutterwave.provider'
  );
  const flutterwave = new FakeFlutterwave();
  const mail = new FakeMail();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(FlutterwavePaymentProvider)
    .useValue(flutterwave)
    .overrideProvider(MailTransport)
    .useValue(mail)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  const { configureApp } = await import('src/app.setup');
  configureApp(app);
  await app.init();
  const sequelize = app.get(Sequelize);
  if (sync) await sequelize.sync({ force: true, logging: false });

  return {
    app,
    sequelize,
    mail,
    flutterwave,
    async close() {
      await app.close();
      await db.drop();
      require('fs').rmSync(process.env.MEDIA_LOCAL_DIR!, { recursive: true, force: true });
      require('fs').rmSync(process.env.PRIVATE_FILES_DIR!, { recursive: true, force: true });
    },
  };
}
