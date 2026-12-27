import { Resolver } from 'node:dns/promises';

/** DNS lookups the domain checks need. Injected (DNS_LOOKUP) so tests never touch the network. */
export interface DnsLookup {
  txt(name: string): Promise<string[][]>;
  cname(name: string): Promise<string[]>;
  a(name: string): Promise<string[]>;
}
export const DNS_LOOKUP = Symbol('DNS_LOOKUP');

const EMPTY = new Set([
  'ENOTFOUND',
  'ENODATA',
  'ESERVFAIL',
  'ENONAME',
  'ETIMEOUT',
  'ECONNREFUSED',
  'NXDOMAIN',
]);

/**
 * Asks public resolvers (DOMAIN_DNS_SERVERS, default Cloudflare and Google)
 * so a vendor's new record is seen as soon as it is published, not after a
 * local cache expires. "No such record" answers are empty lists.
 */
export class NodeDnsLookup implements DnsLookup {
  private readonly resolver = new Resolver({ timeout: 4000, tries: 2 });

  constructor(
    servers = (process.env.DOMAIN_DNS_SERVERS ?? '1.1.1.1,8.8.8.8')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ) {
    if (servers.length) this.resolver.setServers(servers);
  }

  txt(name: string) {
    return this.safe(() => this.resolver.resolveTxt(name));
  }
  cname(name: string) {
    return this.safe(() => this.resolver.resolveCname(name)).then((r) =>
      r.map((h) => h.toLowerCase().replace(/\.$/, '')),
    );
  }
  a(name: string) {
    return this.safe(() => this.resolver.resolve4(name));
  }

  private async safe<T>(run: () => Promise<T[]>): Promise<T[]> {
    try {
      return await run();
    } catch (e) {
      if (EMPTY.has((e as NodeJS.ErrnoException)?.code ?? '')) return [];
      throw e;
    }
  }
}
