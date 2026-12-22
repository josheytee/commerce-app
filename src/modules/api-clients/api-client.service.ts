import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ApiClientModel, SELLING_VENDOR_STATUS, VendorModel } from 'src/infrastructure';
import { RequestClient } from 'src/shared/logging/request-context';
import {
  hashSecret,
  newPublishableKey,
  newSecretKey,
  normaliseOrigin,
  PUBLISHABLE_PREFIX,
  SECRET_PREFIX,
} from './api-client-keys';

const CACHE_MS = 60_000;
const TOUCH_MS = 5 * 60_000;
const MAX_ACTIVE_PER_VENDOR = 10;

export interface ApiClientInput {
  name: string;
  allowed_origins?: string[];
  rate_limit_per_minute?: number | null;
}

/** What callers see: never the secret's hash. */
export function presentClient(c: ApiClientModel, secretKey?: string) {
  return {
    id: c.id,
    name: c.name,
    vendor_id: c.vendor_id,
    publishable_key: c.publishable_key,
    secret_key_hint: `sk_…${c.secret_key_hint}`,
    ...(secretKey && { secret_key: secretKey }),
    allowed_origins: c.allowed_origins ?? [],
    rate_limit_per_minute: c.rate_limit_per_minute,
    last_used_at: c.last_used_at,
    revoked_at: c.revoked_at,
    created_at: c.created_at,
  };
}

type Resolved = { client: ApiClientModel | null; at: number };

@Injectable()
export class ApiClientService {
  private readonly logger = new Logger(ApiClientService.name);
  private readonly cache = new Map<string, Resolved>();
  private origins: { set: Set<string>; at: number } = { set: new Set(), at: 0 };

  // ---------- request-time ----------

  /**
   * The active client for a key, or null. Lookups are cached for a minute
   * per process; revoking through this service clears the cache at once.
   */
  async resolve(key: string): Promise<ApiClientModel | null> {
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.client;

    let where: any;
    if (key.startsWith(PUBLISHABLE_PREFIX)) where = { publishable_key: key };
    else if (key.startsWith(SECRET_PREFIX)) where = { secret_key_hash: hashSecret(key) };
    else return null;

    const client = await ApiClientModel.findOne({ where: { ...where, revoked_at: null } });
    // A vendor's key stops working while the vendor can't sell (suspended, closed).
    if (client?.vendor_id) {
      const vendor = await VendorModel.findByPk(client.vendor_id, { attributes: ['id', 'status'] });
      if (vendor?.status !== SELLING_VENDOR_STATUS) {
        this.cache.set(key, { client: null, at: Date.now() });
        return null;
      }
    }
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(key, { client, at: Date.now() });
    if (client && (!client.last_used_at || Date.now() - client.last_used_at.getTime() > TOUCH_MS)) {
      client.last_used_at = new Date();
      ApiClientModel.update({ last_used_at: client.last_used_at }, { where: { id: client.id } }).catch((e) =>
        this.logger.warn(`could not record use of client ${client.id}: ${e.message}`),
      );
    }
    return client;
  }

  toRequestClient(client: ApiClientModel, key: string): RequestClient {
    return {
      id: client.id,
      vendorId: client.vendor_id ?? null,
      kind: key.startsWith(SECRET_PREFIX) ? 'secret' : 'publishable',
      rateLimitPerMinute: client.rate_limit_per_minute ?? null,
    };
  }

  /** Every origin registered by an active client (for CORS), refreshed each minute. */
  async registeredOrigins(): Promise<Set<string>> {
    if (Date.now() - this.origins.at < CACHE_MS) return this.origins.set;
    const rows = await ApiClientModel.findAll({ where: { revoked_at: null }, attributes: ['allowed_origins'] });
    this.origins = { set: new Set(rows.flatMap((r) => r.allowed_origins ?? [])), at: Date.now() };
    return this.origins.set;
  }

  /** Forget cached key lookups, e.g. after a vendor is suspended. */
  invalidate() {
    this.cache.clear();
    this.origins.at = 0;
  }

  // ---------- management ----------

  list(vendorId: number | null | 'all') {
    const where = vendorId === 'all' ? {} : { vendor_id: vendorId };
    return ApiClientModel.findAll({ where, order: [['created_at', 'DESC']] });
  }

  async get(id: number, vendorId: number | null | 'all'): Promise<ApiClientModel> {
    const client = await ApiClientModel.findByPk(id);
    if (!client || (vendorId !== 'all' && client.vendor_id !== vendorId)) {
      throw new NotFoundException(`API client ${id} not found`);
    }
    return client;
  }

  async create(vendorId: number | null, input: ApiClientInput, userId: number) {
    if (vendorId !== null) {
      const vendor = await VendorModel.findByPk(vendorId);
      if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
      if (vendor.status !== SELLING_VENDOR_STATUS) {
        throw new ForbiddenException('Only verified, active vendors can create API keys');
      }
      const active = await ApiClientModel.count({ where: { vendor_id: vendorId, revoked_at: null } });
      if (active >= MAX_ACTIVE_PER_VENDOR) {
        throw new BadRequestException(`A vendor can have at most ${MAX_ACTIVE_PER_VENDOR} active API clients`);
      }
    }
    const secret = newSecretKey();
    const client = await ApiClientModel.create({
      name: input.name.trim(),
      vendor_id: vendorId,
      publishable_key: newPublishableKey(),
      secret_key_hash: hashSecret(secret),
      secret_key_hint: secret.slice(-4),
      allowed_origins: this.origins_(input.allowed_origins),
      rate_limit_per_minute: input.rate_limit_per_minute ?? null,
      created_by: userId,
    } as any);
    this.invalidate();
    return presentClient(client, secret);
  }

  async update(client: ApiClientModel, input: Partial<ApiClientInput>) {
    if (client.revoked_at) throw new BadRequestException('This API client is revoked');
    await client.update({
      ...(input.name !== undefined && { name: input.name.trim() }),
      ...(input.allowed_origins !== undefined && { allowed_origins: this.origins_(input.allowed_origins) }),
      ...(input.rate_limit_per_minute !== undefined && { rate_limit_per_minute: input.rate_limit_per_minute }),
    });
    this.invalidate();
    return presentClient(client);
  }

  async rotateSecret(client: ApiClientModel) {
    if (client.revoked_at) throw new BadRequestException('This API client is revoked');
    const secret = newSecretKey();
    await client.update({ secret_key_hash: hashSecret(secret), secret_key_hint: secret.slice(-4) });
    this.invalidate();
    return presentClient(client, secret);
  }

  async revoke(client: ApiClientModel) {
    if (!client.revoked_at) await client.update({ revoked_at: new Date() });
    this.invalidate();
    return presentClient(client);
  }

  private origins_(list: string[] = []): string[] {
    const out = new Set<string>();
    for (const raw of list) {
      const origin = normaliseOrigin(raw);
      if (!origin) {
        throw new BadRequestException(
          `Invalid origin "${raw}": use https://host[:port] (http only for localhost), without a path`,
        );
      }
      out.add(origin);
    }
    return [...out];
  }
}

