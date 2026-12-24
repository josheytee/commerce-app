import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Op, QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, PayoutStatus, VendorPayoutModel } from 'src/infrastructure';
import { PlatformSettingModel } from 'src/infrastructure/database/models/platform-setting.model';
import type { AdminActor } from 'src/modules/admin/vendors/admin-vendor.service';
import { scheduleJob } from 'src/shared/background-jobs';
import { addBusinessDays, isBusinessDay, lagosDateOf, lagosMidnight } from './business-days';
import { PayoutService } from './payout.service';
import {
  availableAt,
  defaultSettlementSettings,
  holdLabel,
  loadSettlementSettings,
  normaliseSettlementSettings,
  SETTLEMENT_RUN_KEY,
  SETTLEMENT_SETTINGS_KEY,
  SettlementSettings,
} from './settlement-settings';

/** A processing payout this old is asked about again. */
const STUCK_AFTER_MS = 30 * 60_000;
/** Details kept on the run record. */
const MAX_RUN_DETAILS = 200;

export interface SettlementRun {
  date: string;
  started_at: string;
  finished_at: string | null;
  trigger: 'schedule' | 'staff';
  by: number | null;
  vendors_considered: number;
  created: Array<{ vendor_id: number; payout_id: number; reference: string; amount: string }>;
  skipped: Array<{ vendor_id: number; reason: string }>;
  total_requested: string;
}

export interface ReconciliationIssue {
  payout_id: number;
  reference: string;
  vendor_id: number;
  status: string;
  amount: string;
  problems: string[];
}

/**
 * Settlement: the settlement settings, the daily scheduled payout run, and
 * reconciliation of payouts against the ledger and the payment provider.
 *
 * The daily run happens once per Lagos business day, at the first hourly
 * check after midnight (or when the server next wakes). It creates payout
 * requests only; staff approve each one as before. Nothing here moves money.
 */
@Injectable()
export class SettlementService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SettlementService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sequelize: Sequelize,
    private readonly payouts: PayoutService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = scheduleJob('settlement', 60 * 60 * 1000, () => this.tick());
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Hourly: the day's scheduled run (if due) and a check on stuck transfers. */
  async tick(now = new Date()) {
    await this.runDaily({ now });
    await this.refreshStuck(now);
  }

  async get(now = new Date()) {
    const row = await PlatformSettingModel.findOne({ where: { key: SETTLEMENT_SETTINGS_KEY } });
    const settings = await loadSettlementSettings();
    return {
      settings,
      defaults: defaultSettlementSettings(),
      is_default: !row,
      updated_at: row?.updated_at ?? null,
      updated_by: row?.updated_by ?? null,
      hold_label: holdLabel(settings.hold),
      /** When something delivered now would become payable. */
      delivered_now_available_at: availableAt(now, settings),
      next_business_day: lagosMidnight(addBusinessDays(now, 1, settings.holidays)),
      last_run: await this.lastRun(),
    };
  }

  /** Staff: change any part of the settings (audited). New credits use them; existing entries keep their dates. */
  async update(patch: Record<string, unknown>, actor: AdminActor) {
    await this.sequelize.transaction(async (transaction) => {
      const row = await PlatformSettingModel.findOne({
        where: { key: SETTLEMENT_SETTINGS_KEY },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const before = row ? normaliseSettlementSettings(row.value) : defaultSettlementSettings();
      const next = normaliseSettlementSettings(
        {
          ...patch,
          hold: { ...before.hold, ...((patch.hold as object) ?? {}) },
          scheduled_payouts: { ...before.scheduled_payouts, ...((patch.scheduled_payouts as object) ?? {}) },
          instant: { ...before.instant, ...((patch.instant as object) ?? {}) },
        },
        before,
      );
      if (row) await row.update({ value: next as any, updated_by: actor.userId }, { transaction });
      else {
        await PlatformSettingModel.create(
          { key: SETTLEMENT_SETTINGS_KEY, value: next as any, updated_by: actor.userId } as any,
          { transaction },
        );
      }
      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: 'platform.settlement_settings',
          entity: 'platform_settings',
          entity_id: 0,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: before,
          new_values: next,
        } as any,
        { transaction },
      );
    });
    return this.get();
  }

  /** What a vendor needs to know about when they are paid. */
  async forVendor(now = new Date()) {
    const s = await loadSettlementSettings();
    return {
      hold: { ...s.hold, label: holdLabel(s.hold) },
      delivered_now_available_at: availableAt(now, s),
      scheduled_payouts: s.scheduled_payouts.enabled,
      next_scheduled_run: s.scheduled_payouts.enabled ? lagosMidnight(await this.nextRunDate(now, s)) : null,
      payout_account_hold_hours: s.payout_account_hold_hours,
      minimum_payout: s.minimum_payout.toFixed(2),
      /** Whether Ojalanta offers instant payouts at all; each business must also be enabled (see payouts/instant). */
      instant_offered: s.instant.enabled,
    };
  }

  /** Today if it is a business day and today's run hasn't happened, else the next business day. */
  private async nextRunDate(now: Date, s: SettlementSettings): Promise<string> {
    const today = lagosDateOf(now);
    const last = await this.lastRun();
    if (isBusinessDay(today, s.holidays) && !(last?.date === today && last.trigger === 'schedule')) return today;
    return addBusinessDays(now, 1, s.holidays);
  }

  async lastRun(): Promise<SettlementRun | null> {
    const row = await PlatformSettingModel.findOne({ where: { key: SETTLEMENT_RUN_KEY } });
    return (row?.value as unknown as SettlementRun) ?? null;
  }

  /**
   * The scheduled run: a payout request for each active vendor whose
   * available balance has reached the minimum. The timer runs it once per
   * business day while scheduled payouts are on. Staff may run it at any
   * time; vendors who already have a payout open are skipped, so a second
   * run the same day only picks up what changed.
   */
  async runDaily(opts: { now?: Date; actor?: AdminActor } = {}): Promise<SettlementRun | { skipped: string }> {
    const now = opts.now ?? new Date();
    const settings = await loadSettlementSettings();
    const today = lagosDateOf(now);
    const byStaff = !!opts.actor;
    if (!byStaff) {
      if (!settings.scheduled_payouts.enabled) return { skipped: 'Scheduled payouts are off' };
      if (!isBusinessDay(today, settings.holidays)) return { skipped: `${today} is not a business day` };
    }

    // Claim the day: two servers (or two ticks) must not both run it.
    const run: SettlementRun | null = await this.sequelize.transaction(async (transaction) => {
      await this.sequelize.query(`SELECT pg_advisory_xact_lock(hashtext('settlement-daily-run'))`, { transaction });
      const row = await PlatformSettingModel.findOne({ where: { key: SETTLEMENT_RUN_KEY }, transaction });
      if (!byStaff && (row?.value as unknown as SettlementRun | undefined)?.date === today) return null;
      const started: SettlementRun = {
        date: today,
        started_at: now.toISOString(),
        finished_at: null,
        trigger: byStaff ? 'staff' : 'schedule',
        by: opts.actor?.userId ?? null,
        vendors_considered: 0,
        created: [],
        skipped: [],
        total_requested: '0.00',
      };
      if (row) await row.update({ value: started as any, updated_by: opts.actor?.userId ?? null }, { transaction });
      else {
        await PlatformSettingModel.create(
          { key: SETTLEMENT_RUN_KEY, value: started as any, updated_by: opts.actor?.userId ?? null } as any,
          { transaction },
        );
      }
      return started;
    });
    if (!run) return { skipped: `Already ran on ${today}` };

    const candidates = await this.sequelize.query<{ vendor_id: number }>(
      `SELECT e."vendor_id"
         FROM "vendor_ledger_entries" e
         JOIN "vendors" v ON v."id" = e."vendor_id" AND v."status" = 'active' AND v."deleted_at" IS NULL
        WHERE e."available_at" <= :now
        GROUP BY e."vendor_id"
       HAVING SUM(e."amount") > 0 AND SUM(e."amount") >= :minimum
        ORDER BY e."vendor_id"`,
      { replacements: { now, minimum: settings.minimum_payout }, type: QueryTypes.SELECT },
    );
    run.vendors_considered = candidates.length;
    let total = 0;
    for (const { vendor_id } of candidates) {
      try {
        const p = await this.payouts.requestScheduled(vendor_id);
        total += Number(p.amount);
        if (run.created.length < MAX_RUN_DETAILS) {
          run.created.push({ vendor_id, payout_id: p.id, reference: p.reference, amount: p.amount });
        }
      } catch (error) {
        if (run.skipped.length < MAX_RUN_DETAILS) {
          run.skipped.push({ vendor_id, reason: ((error as Error).message ?? String(error)).slice(0, 200) });
        }
      }
    }
    run.total_requested = total.toFixed(2);
    run.finished_at = new Date().toISOString();
    await PlatformSettingModel.update({ value: run as any }, { where: { key: SETTLEMENT_RUN_KEY } });
    if (opts.actor) {
      await AuditLogModel.create({
        user_id: opts.actor.userId,
        action: 'platform.settlement_run',
        entity: 'platform_settings',
        entity_id: 0,
        ip_address: opts.actor.ip?.slice(0, 45),
        user_agent: opts.actor.userAgent,
        new_values: { date: run.date, created: run.created.length, skipped: run.skipped.length, total: run.total_requested },
      } as any);
    }
    this.logger.log(`Settlement run ${run.date}: ${run.created.length} payout(s) requested, ${run.skipped.length} skipped`);
    return run;
  }

  /** Ask the provider again about payouts processing for a while (lost webhooks). */
  async refreshStuck(now = new Date()): Promise<number> {
    const stuck = await VendorPayoutModel.findAll({
      where: {
        status: PayoutStatus.PROCESSING,
        transfer_id: { [Op.ne]: null },
        reviewed_at: { [Op.lt]: new Date(now.getTime() - STUCK_AFTER_MS) },
      },
      attributes: ['id', 'reference'],
      limit: 100,
    });
    let settled = 0;
    for (const p of stuck) {
      try {
        const after = await this.payouts.refresh(p.id);
        if (after.status !== PayoutStatus.PROCESSING) settled++;
      } catch (error) {
        this.logger.warn(`Payout ${p.reference}: refresh failed: ${(error as Error).message}`);
      }
    }
    return settled;
  }

  /**
   * Compare every payout with its ledger entries and with what the provider
   * reported. Read only: staff fix what it finds (retry, ledger adjustment,
   * or with the provider).
   *
   * - one payout debit, equal to the payout amount;
   * - one reversal (the amount back) for a cancelled, rejected or failed
   *   payout, and none for any other;
   * - a paid payout: the provider's amount matches and it still reports
   *   success;
   * - processing for more than a day.
   */
  async reconciliation(now = new Date()) {
    const rows = await this.sequelize.query<any>(
      `SELECT p."id", p."reference", p."vendor_id", p."status", p."amount", p."fee_amount", p."provider_status", p."provider_amount",
              p."transfer_id", p."reviewed_at",
              COUNT(e."id") FILTER (WHERE e."type" = 'payout')::int AS debits,
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'payout'), 0) AS debited,
              COUNT(e."id") FILTER (WHERE e."type" = 'payout_reversal')::int AS reversals,
              COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'payout_reversal'), 0) AS returned
         FROM "vendor_payouts" p
         LEFT JOIN "vendor_ledger_entries" e ON e."payout_id" = p."id"
        GROUP BY p."id"
       HAVING COUNT(e."id") FILTER (WHERE e."type" = 'payout') <> 1
           OR COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'payout'), 0) <> -p."amount"
           OR (p."status" IN ('cancelled', 'rejected', 'failed')
               AND (COUNT(e."id") FILTER (WHERE e."type" = 'payout_reversal') <> 1
                    OR COALESCE(SUM(e."amount") FILTER (WHERE e."type" = 'payout_reversal'), 0) <> p."amount"))
           OR (p."status" NOT IN ('cancelled', 'rejected', 'failed')
               AND COUNT(e."id") FILTER (WHERE e."type" = 'payout_reversal') <> 0)
           OR (p."status" = 'paid' AND p."provider_amount" IS NOT NULL AND p."provider_amount" <> p."amount" - p."fee_amount")
           OR (p."status" = 'paid' AND p."provider_status" IS NOT NULL AND p."provider_status" <> 'SUCCESSFUL')
           OR (p."status" = 'processing' AND p."reviewed_at" < :dayAgo)
        ORDER BY p."id" DESC
        LIMIT 500`,
      { replacements: { dayAgo: new Date(now.getTime() - 86_400_000) }, type: QueryTypes.SELECT },
    );
    const [{ checked }] = await this.sequelize.query<{ checked: number }>(
      `SELECT count(*)::int AS checked FROM "vendor_payouts"`,
      { type: QueryTypes.SELECT },
    );
    const closed = ['cancelled', 'rejected', 'failed'];
    const issues: ReconciliationIssue[] = rows.map((r) => {
      const amount = Number(r.amount);
      const problems: string[] = [];
      if (r.debits !== 1) problems.push(`${r.debits} payout debits in the ledger (expected 1)`);
      else if (Math.abs(Number(r.debited) + amount) > 0.005) {
        problems.push(`The ledger debit is ${Number(r.debited).toFixed(2)}, not -${amount.toFixed(2)}`);
      }
      if (closed.includes(r.status)) {
        if (r.reversals !== 1) problems.push(`${r.reversals} reversals for a ${r.status} payout (expected 1)`);
        else if (Math.abs(Number(r.returned) - amount) > 0.005) {
          problems.push(`The reversal is ${Number(r.returned).toFixed(2)}, not ${amount.toFixed(2)}`);
        }
      } else if (r.reversals !== 0) {
        problems.push(`${r.reversals} reversal(s) on a ${r.status} payout (expected none)`);
      }
      const sent = amount - Number(r.fee_amount ?? 0);
      if (r.status === 'paid' && r.provider_amount !== null && Math.abs(Number(r.provider_amount) - sent) > 0.005) {
        problems.push(`The provider sent ${Number(r.provider_amount).toFixed(2)}, not ${sent.toFixed(2)}`);
      }
      if (r.status === 'paid' && r.provider_status !== null && r.provider_status !== 'SUCCESSFUL') {
        problems.push(`Paid here, but the provider now reports ${r.provider_status}`);
      }
      if (r.status === 'processing' && r.reviewed_at && new Date(r.reviewed_at).getTime() < now.getTime() - 86_400_000) {
        problems.push(
          r.transfer_id
            ? 'Processing for over a day; the provider has not settled it'
            : 'Processing for over a day with no transfer id; check the provider by reference',
        );
      }
      return {
        payout_id: r.id,
        reference: r.reference,
        vendor_id: r.vendor_id,
        status: r.status,
        amount: amount.toFixed(2),
        problems,
      };
    });
    return { checked_at: now, payouts_checked: checked, issues };
  }
}
