import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Sequelize } from 'sequelize-typescript';
import {
  FlutterwaveBank,
  FlutterwavePaymentProvider,
  PaymentProviderError,
} from 'src/infrastructure/payment/providers/flutterwave.provider';
import { AuditLogModel, VendorPayoutAccountModel } from 'src/infrastructure';
import { loadSettlementSettings } from './settlement-settings';

const BANKS_TTL_MS = 6 * 60 * 60 * 1000;

export function maskAccountNumber(n: string): string {
  return n.length <= 4 ? n : '*'.repeat(n.length - 4) + n.slice(-4);
}

export interface PayoutAccountView {
  bank_code: string;
  bank_name: string;
  account_number: string; // masked
  account_name: string;
  currency: string;
  changed_at: Date;
  /** When payouts may go to this account. */
  usable_from: Date;
}

@Injectable()
export class PayoutAccountService {
  private readonly logger = new Logger(PayoutAccountService.name);
  private banksCache: { at: number; banks: FlutterwaveBank[] } | null = null;

  constructor(
    private readonly flutterwave: FlutterwavePaymentProvider,
    private readonly sequelize: Sequelize,
  ) {}

  async banks(): Promise<FlutterwaveBank[]> {
    if (this.banksCache && Date.now() - this.banksCache.at < BANKS_TTL_MS) {
      return this.banksCache.banks;
    }
    try {
      const banks = [...(await this.flutterwave.listBanks('NG'))].sort((a, b) => a.name.localeCompare(b.name));
      this.banksCache = { at: Date.now(), banks };
      return banks;
    } catch (error) {
      if (this.banksCache) return this.banksCache.banks;
      throw this.unavailable(error);
    }
  }

  async get(vendorId: number): Promise<PayoutAccountView | null> {
    const account = await VendorPayoutAccountModel.findOne({ where: { vendor_id: vendorId } });
    if (!account) return null;
    const { payout_account_hold_hours } = await loadSettlementSettings();
    return present(account, payout_account_hold_hours);
  }

  /** The full record, for sending a payout. Not for API output. */
  findRaw(vendorId: number, transaction?: any) {
    return VendorPayoutAccountModel.findOne({ where: { vendor_id: vendorId }, transaction });
  }

  /**
   * Set the vendor's payout account. The bank must recognise the account;
   * the holder name is the bank's. Changing it restarts the hold
   * (settlement setting payout_account_hold_hours).
   */
  async set(vendorId: number, userId: number, bankCode: string, accountNumber: string): Promise<PayoutAccountView> {
    const bank = (await this.banks()).find((b) => b.code === bankCode);
    if (!bank) throw new BadRequestException('Unknown bank code');

    let accountName: string | null;
    try {
      accountName = await this.flutterwave.resolveAccount(accountNumber, bankCode);
    } catch (error) {
      throw this.unavailable(error);
    }
    if (!accountName) {
      throw new BadRequestException('The bank does not recognise this account number');
    }

    return this.sequelize.transaction(async (t) => {
      const existing = await VendorPayoutAccountModel.findOne({
        where: { vendor_id: vendorId },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      const { payout_account_hold_hours: holdHours } = await loadSettlementSettings(t);
      const before = existing ? present(existing, holdHours) : null;
      const same = existing && existing.bank_code === bankCode && existing.account_number === accountNumber;
      const values = {
        bank_code: bankCode,
        bank_name: bank.name,
        account_number: accountNumber,
        account_name: accountName,
        currency: 'NGN',
        // Re-confirming the same account does not restart the cooldown.
        changed_at: same ? existing.changed_at : new Date(),
        changed_by: same ? existing.changed_by : userId,
      };
      const account = existing
        ? await existing.update(values, { transaction: t })
        : await VendorPayoutAccountModel.create({ vendor_id: vendorId, ...values } as any, { transaction: t });

      const after = present(account, holdHours);
      if (!same) {
        await AuditLogModel.create(
          {
            user_id: userId,
            action: 'vendor.payout_account',
            entity: 'vendor',
            entity_id: vendorId,
            old_values: before ? { bank_name: before.bank_name, account_number: before.account_number, account_name: before.account_name } : null,
            new_values: { bank_name: after.bank_name, account_number: after.account_number, account_name: after.account_name },
          } as any,
          { transaction: t },
        );
      }
      return after;
    });
  }

  private unavailable(error: unknown) {
    if (!(error instanceof PaymentProviderError)) this.logger.error(error);
    return new ServiceUnavailableException('The payment provider is unavailable; try again shortly');
  }
}

/** holdHours: the settlement settings' payout_account_hold_hours. */
export function present(a: VendorPayoutAccountModel, holdHours: number): PayoutAccountView {
  const changed = new Date(a.changed_at);
  return {
    bank_code: a.bank_code,
    bank_name: a.bank_name,
    account_number: maskAccountNumber(a.account_number),
    account_name: a.account_name,
    currency: a.currency,
    changed_at: changed,
    usable_from: new Date(changed.getTime() + holdHours * 3600_000),
  };
}
