import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { randomBytes } from 'node:crypto';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import {
  DnsRecord,
  VendorDomainModel,
} from 'src/infrastructure/database/models/vendor-domain.model';
import { VendorDomainEventModel } from 'src/infrastructure/database/models/vendor-domain-event.model';
import { SELLING_VENDOR_STATUS } from 'src/infrastructure/database/selling-vendor';
import { runJob, scheduleJob } from 'src/shared/background-jobs';
import { DNS_LOOKUP, DnsLookup } from './dns-lookup';
import {
  CHECK_WINDOW_HOURS,
  MAX_DOMAINS_PER_VENDOR,
  normaliseHostname,
  originOf,
  txtHasToken,
  verifyRecordName,
  verifyRecordValue,
} from './hostname';
import {
  DOMAIN_PROVIDER,
  DomainProvider,
  DomainProviderError,
} from './providers/domain-provider';

const CACHE_MS = 60_000;
const JOB_INTERVAL_MS = Number(
  process.env.DOMAIN_CHECK_INTERVAL_MS ?? 10 * 60_000,
);
/** Active domains are re-checked this often (certificate renewals, DNS moved away). */
const ACTIVE_RECHECK_MS = 6 * 60 * 60_000;
const BATCH = 25;

/** What the storefront needs to serve a hostname. */
export interface HostResolution {
  vendor_id: number;
  vendor_slug: string;
  hostname: string;
  /** The business's primary domain: other hostnames redirect to it. */
  primary_hostname: string | null;
}

/**
 * Custom shop domains: a business adds a hostname, proves it owns it with a
 * TXT record, points it at the storefront, and once HTTPS works the shop
 * answers on it. The storefront asks resolveHost() which shop a hostname
 * belongs to; it never takes a vendor id from the request.
 */
@Injectable()
export class DomainsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DomainsService.name);
  private hosts = new Map<
    string,
    { at: number; value: HostResolution | null }
  >();
  private origins = { at: 0, set: new Set<string>() };
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    @Inject(DOMAIN_PROVIDER) private readonly provider: DomainProvider,
    @Inject(DNS_LOOKUP) private readonly dns: DnsLookup,
  ) {}

  onApplicationBootstrap() {
    if (JOB_INTERVAL_MS > 0 && process.env.NODE_ENV !== 'test') {
      this.timer = scheduleJob('domain-checks', JOB_INTERVAL_MS, () =>
        this.checkDue(),
      );
    }
  }
  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------------------------------------------------------------------------
  // Vendor
  // ---------------------------------------------------------------------------

  async list(vendorId: number) {
    const rows = await VendorDomainModel.findAll({
      where: { vendor_id: vendorId },
      order: [['created_at', 'ASC']],
    });
    return {
      provider: this.provider.name,
      domains: rows.map((d) => this.view(d)),
    };
  }

  async events(vendorId: number, id: number) {
    const domain = await this.find(vendorId, id);
    const rows = await VendorDomainEventModel.findAll({
      where: { domain_id: domain.id },
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: 50,
    });
    return rows.map((e) => ({
      type: e.type,
      message: e.message,
      at: e.get('created_at'),
    }));
  }

  async add(vendorId: number, input: unknown, userId: number | null) {
    const parsed = normaliseHostname(input);
    if (!parsed.ok) {
      throw new BadRequestException({
        message: parsed.reason,
        errors: [{ field: 'hostname', message: parsed.reason }],
      });
    }
    const hostname = parsed.hostname!;
    const count = await VendorDomainModel.count({
      where: { vendor_id: vendorId },
    });
    if (count >= MAX_DOMAINS_PER_VENDOR) {
      throw new BadRequestException(
        `A shop can have up to ${MAX_DOMAINS_PER_VENDOR} domains. Remove one first.`,
      );
    }
    if (
      await VendorDomainModel.findOne({
        where: { vendor_id: vendorId, hostname },
      })
    ) {
      throw new ConflictException('This domain is already on your list.');
    }
    if (
      await VendorDomainModel.findOne({
        where: { hostname, verified_at: { [Op.ne]: null } },
      })
    ) {
      throw new ConflictException(
        'This domain is connected to another shop on Ojalanta.',
      );
    }
    let domain: VendorDomainModel;
    try {
      domain = await VendorDomainModel.create({
        vendor_id: vendorId,
        hostname,
        status: 'pending',
        ssl_status: 'pending',
        is_primary: false,
        verification_token: randomBytes(16).toString('hex'),
        provider: this.provider.name,
        check_until: this.deadline(),
        created_by: userId,
      } as any);
    } catch (e) {
      if (e instanceof UniqueConstraintError)
        throw new ConflictException('This domain is already on your list.');
      throw e;
    }
    await this.event(domain, 'added', `Added ${hostname}`, userId);
    return this.view(domain);
  }

  /** "Check now": runs the next step straight away. Failed domains get a fresh checking window. */
  async checkNow(vendorId: number, id: number, userId: number | null) {
    const domain = await this.find(vendorId, id);
    if (domain.status === 'failed') {
      await domain.update({
        status: domain.verified_at ? 'verified' : 'pending',
        check_until: this.deadline(),
        failure_reason: null,
      });
    }
    await this.check(domain, userId);
    return this.view(await domain.reload());
  }

  async setPrimary(vendorId: number, id: number, userId: number | null) {
    const domain = await this.find(vendorId, id);
    if (domain.status !== 'active') {
      throw new BadRequestException(
        'Only a connected domain (with HTTPS working) can be the main address.',
      );
    }
    if (!domain.is_primary) {
      await this.sequelize.transaction(async (t) => {
        await VendorDomainModel.update(
          { is_primary: false },
          { where: { vendor_id: vendorId, is_primary: true }, transaction: t },
        );
        await domain.update({ is_primary: true }, { transaction: t });
        await this.event(
          domain,
          'primary',
          `${domain.hostname} is now the main address`,
          userId,
          t,
        );
      });
      this.invalidate();
    }
    return this.view(domain);
  }

  /**
   * Makes the Ojalanta address the main one again. Connected domains keep
   * serving the shop; the canonical address goes back to ojalanta.com.
   */
  async clearPrimary(vendorId: number, userId: number | null) {
    const current = await VendorDomainModel.findOne({
      where: { vendor_id: vendorId, is_primary: true },
    });
    if (current) {
      await current.update({ is_primary: false });
      await this.event(
        current,
        'primary_cleared',
        'The Ojalanta address is the main one again',
        userId,
      );
      this.invalidate();
    }
    return this.list(vendorId);
  }

  async remove(vendorId: number, id: number, userId: number | null) {
    const domain = await this.find(vendorId, id);
    if (domain.verified_at) {
      try {
        await this.provider.detach(domain.hostname);
      } catch (e) {
        // The shop stops answering on it either way (resolveHost ignores removed domains)
        this.logger.warn(
          `detach ${domain.hostname} failed: ${(e as Error).message}`,
        );
        await this.event(
          domain,
          'provider_error',
          (e as Error).message,
          userId,
        );
      }
    }
    await this.sequelize.transaction(async (t) => {
      await domain.update({ is_primary: false }, { transaction: t });
      await this.event(
        domain,
        'removed',
        `Removed ${domain.hostname}`,
        userId,
        t,
      );
      await domain.destroy({ transaction: t });
    });
    this.invalidate();
    return { removed: true };
  }

  // ---------------------------------------------------------------------------
  // Storefront and other modules
  // ---------------------------------------------------------------------------

  /**
   * Which shop answers on this hostname: only active domains of businesses
   * that can sell. Cached for a minute (answers and misses alike).
   */
  async resolveHost(raw: string): Promise<HostResolution | null> {
    const parsed = normaliseHostname(raw);
    if (!parsed.ok) return null;
    const hostname = parsed.hostname!;
    const hit = this.hosts.get(hostname);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const domain = await VendorDomainModel.findOne({
      where: { hostname, status: 'active' },
      include: [
        {
          model: VendorModel,
          attributes: ['id', 'slug', 'status'],
          required: true,
        },
      ],
    });
    let value: HostResolution | null = null;
    if (domain && domain.vendor.status === SELLING_VENDOR_STATUS) {
      value = {
        vendor_id: domain.vendor_id,
        vendor_slug: domain.vendor.slug,
        hostname,
        primary_hostname: await this.primaryHostname(domain.vendor_id),
      };
    }
    if (this.hosts.size > 5000) this.hosts.clear();
    this.hosts.set(hostname, { at: Date.now(), value });
    return value;
  }

  /** The business's main domain, if it has an active one. */
  async primaryHostname(vendorId: number): Promise<string | null> {
    const d = await VendorDomainModel.findOne({
      where: { vendor_id: vendorId, is_primary: true, status: 'active' },
      attributes: ['hostname'],
    });
    return d?.hostname ?? null;
  }

  /** https origins of every active domain (CORS, client keys). Cached for a minute. */
  async activeOrigins(): Promise<Set<string>> {
    if (Date.now() - this.origins.at < CACHE_MS) return this.origins.set;
    const rows = await VendorDomainModel.findAll({
      where: { status: 'active' },
      attributes: ['hostname'],
    });
    this.origins = {
      at: Date.now(),
      set: new Set(rows.map((r) => originOf(r.hostname))),
    };
    return this.origins.set;
  }

  /** Is this hostname an active domain of this business? (payment return address) */
  async isActiveDomainOf(
    vendorId: number,
    hostname: string | null,
  ): Promise<boolean> {
    if (!hostname) return false;
    const r = await this.resolveHost(hostname);
    return !!r && r.vendor_id === vendorId;
  }

  invalidate() {
    this.hosts.clear();
    this.origins.at = 0;
  }

  // ---------------------------------------------------------------------------
  // Checks
  // ---------------------------------------------------------------------------

  /** The background job: domains still being set up, and active ones now and then. */
  async checkDue() {
    const now = new Date();
    const due = await VendorDomainModel.findAll({
      where: {
        [Op.or]: [
          { status: { [Op.in]: ['pending', 'verified'] } },
          {
            status: 'active',
            last_checked_at: {
              [Op.lt]: new Date(now.getTime() - ACTIVE_RECHECK_MS),
            },
          },
        ],
      },
      order: [['last_checked_at', 'ASC NULLS FIRST']],
      limit: BATCH,
    });
    for (const d of due) {
      await runJob(`domain-check ${d.hostname}`, () => this.check(d, null));
    }
    return due.length;
  }

  /** One step forward for a domain: ownership, then routing and HTTPS. */
  async check(domain: VendorDomainModel, userId: number | null) {
    const now = new Date();
    if (domain.status === 'pending') await this.checkOwnership(domain, userId);
    if (domain.status === 'verified' || domain.status === 'active')
      await this.checkServing(domain, userId);

    if (
      (domain.status === 'pending' || domain.status === 'verified') &&
      domain.check_until &&
      domain.check_until < now
    ) {
      const reason =
        domain.status === 'pending'
          ? `We couldn't find the ownership record within ${CHECK_WINDOW_HOURS} hours.`
          : `The domain didn't reach the shop over HTTPS within ${CHECK_WINDOW_HOURS} hours.`;
      await domain.update({
        status: 'failed',
        failure_reason: `${reason} Fix the DNS records, then check again.`,
      });
      await this.event(domain, 'failed', reason, userId);
    }
    await domain.update({ last_checked_at: now });
  }

  private async checkOwnership(
    domain: VendorDomainModel,
    userId: number | null,
  ) {
    const txt = await this.dns.txt(verifyRecordName(domain.hostname));
    if (!txtHasToken(txt, domain.verification_token)) {
      await domain.update({
        failure_reason:
          'The ownership TXT record was not found yet. DNS changes can take a few hours.',
      });
      return;
    }
    try {
      await this.sequelize.transaction(async (t) => {
        await domain.update(
          {
            status: 'verified',
            verified_at: new Date(),
            failure_reason: null,
            check_until: this.deadline(),
          },
          { transaction: t },
        );
        await this.event(domain, 'verified', 'Ownership confirmed', userId, t);
      });
    } catch (e) {
      if (e instanceof UniqueConstraintError) {
        await domain.reload();
        await domain.update({
          status: 'failed',
          failure_reason:
            'This domain is connected to another shop on Ojalanta.',
        });
        await this.event(
          domain,
          'failed',
          'Another shop verified this domain first',
          userId,
        );
        return;
      }
      throw e;
    }
    // Others' unproven claims on the same hostname can't succeed any more
    await VendorDomainModel.update(
      {
        status: 'failed',
        failure_reason: 'This domain is connected to another shop on Ojalanta.',
      },
      {
        where: {
          hostname: domain.hostname,
          id: { [Op.ne]: domain.id },
          verified_at: null,
        },
      },
    );
    try {
      const attached = await this.provider.attach(domain.hostname);
      await domain.update({
        provider_ref: attached.ref,
        provider_records: attached.records?.length ? attached.records : null,
      });
    } catch (e) {
      await this.providerFailed(domain, e, userId);
    }
  }

  private async checkServing(domain: VendorDomainModel, userId: number | null) {
    let status;
    try {
      status = await this.provider.status(domain.hostname);
    } catch (e) {
      await this.providerFailed(domain, e, userId);
      return;
    }
    const records = status.records?.length ? status.records : null;
    if (status.ssl === 'active' && status.routed) {
      if (domain.status !== 'active') {
        await this.sequelize.transaction(async (t) => {
          const hasPrimary = await VendorDomainModel.count({
            where: { vendor_id: domain.vendor_id, is_primary: true },
            transaction: t,
          });
          await domain.update(
            {
              status: 'active',
              ssl_status: 'active',
              activated_at: new Date(),
              failure_reason: null,
              provider_records: records,
              check_until: null,
              // The first connected domain becomes the main address
              is_primary: hasPrimary === 0,
            },
            { transaction: t },
          );
          await this.event(
            domain,
            'active',
            `${domain.hostname} is connected and secure`,
            userId,
            t,
          );
        });
        this.invalidate();
      } else {
        await domain.update({ ssl_status: 'active', failure_reason: null });
      }
      return;
    }
    if (domain.status === 'active') {
      // Already serving: keep serving (no flapping), but say what is wrong
      await domain.update({
        failure_reason: status.message ?? 'The last check failed.',
      });
      await this.event(
        domain,
        'check',
        status.message ?? 'Check failed while active',
        userId,
      );
      return;
    }
    await domain.update({
      ssl_status: status.ssl === 'failed' ? 'failed' : 'pending',
      provider_records: records,
      failure_reason: status.message ?? null,
    });
  }

  private async providerFailed(
    domain: VendorDomainModel,
    e: unknown,
    userId: number | null,
  ) {
    if (!(e instanceof DomainProviderError)) throw e;
    this.logger.warn(`${this.provider.name} ${domain.hostname}: ${e.message}`);
    await domain.update({ failure_reason: e.message });
    await this.event(domain, 'provider_error', e.message, userId);
  }

  // ---------------------------------------------------------------------------

  private async find(vendorId: number, id: number) {
    const domain = await VendorDomainModel.findOne({
      where: { id, vendor_id: vendorId },
    });
    if (!domain) throw new NotFoundException('Domain not found');
    return domain;
  }

  private deadline() {
    return new Date(Date.now() + CHECK_WINDOW_HOURS * 3600_000);
  }

  private event(
    domain: VendorDomainModel,
    type: string,
    message: string | null,
    userId: number | null,
    transaction?: Transaction,
  ) {
    return VendorDomainEventModel.create(
      {
        domain_id: domain.id,
        vendor_id: domain.vendor_id,
        type,
        message: message?.slice(0, 500) ?? null,
        created_by: userId,
      } as any,
      { transaction },
    );
  }

  /** What Shop Admin shows: status, what's wrong, and the records to add. */
  view(d: VendorDomainModel) {
    const records: DnsRecord[] = [
      {
        type: 'TXT',
        name: verifyRecordName(d.hostname),
        value: verifyRecordValue(d.verification_token),
        purpose: 'ownership',
      },
      ...this.provider.routingRecords(d.hostname),
      ...(d.provider_records ?? []),
    ];
    return {
      id: d.id,
      hostname: d.hostname,
      status: d.status,
      ssl_status: d.ssl_status,
      is_primary: d.is_primary,
      provider: d.provider,
      failure_reason: d.failure_reason,
      verified_at: d.verified_at,
      activated_at: d.activated_at,
      last_checked_at: d.last_checked_at,
      check_until: d.check_until,
      created_at: d.get('created_at'),
      records,
      routing_configured: this.provider.routingRecords(d.hostname).length > 0,
    };
  }
}
