import type { DnsRecord } from 'src/infrastructure/database/models/vendor-domain.model';

/**
 * Where the storefront is hosted, as far as custom domains go. The domain
 * service only talks to this interface, so moving host means writing one
 * more provider, not changing the rest (DOMAIN_PROVIDER picks it).
 */
export interface DomainProvider {
  readonly name: string;
  /** The records that point the hostname at the storefront. */
  routingRecords(hostname: string): DnsRecord[];
  /** Tell the host to serve (and get a certificate for) the hostname. Idempotent. */
  attach(
    hostname: string,
  ): Promise<{ ref: string | null; records?: DnsRecord[] }>;
  /** Is the hostname pointed here, and does it have a certificate? */
  status(hostname: string): Promise<ProviderStatus>;
  /** Stop serving the hostname. Idempotent: a hostname the host doesn't have is fine. */
  detach(hostname: string): Promise<void>;
}

export interface ProviderStatus {
  /** DNS points the hostname at the storefront. */
  routed: boolean;
  /** HTTPS works with a valid certificate, and the storefront answers. */
  ssl: 'pending' | 'active' | 'failed';
  /** Extra records the host still needs (e.g. its own ownership TXT). */
  records?: DnsRecord[];
  /** Why not yet, in words for the vendor. */
  message?: string;
}

export const DOMAIN_PROVIDER = Symbol('DOMAIN_PROVIDER');

/** A provider call failed (host API down, bad credentials): the domain is left as it was. */
export class DomainProviderError extends Error {}
