import type { DnsRecord } from 'src/infrastructure/database/models/vendor-domain.model';
import type { DnsLookup } from '../dns-lookup';
import { isApex } from '../hostname';
import { DomainProvider, ProviderStatus } from './domain-provider';
import { probeStorefront } from './storefront-probe';

/**
 * Any host, set up by hand: an operator adds the hostname to the storefront's
 * hosting (and its certificate) when told to. The app only checks that DNS
 * points at DOMAIN_CNAME_TARGET / DOMAIN_A_TARGET and that the storefront
 * answers over HTTPS on the hostname.
 */
export class ManualDomainProvider implements DomainProvider {
  readonly name = 'manual';

  constructor(
    private readonly dns: DnsLookup,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private get cnameTarget() {
    return (this.env.DOMAIN_CNAME_TARGET ?? '')
      .trim()
      .toLowerCase()
      .replace(/\.$/, '');
  }
  private get aTargets() {
    return (this.env.DOMAIN_A_TARGET ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  routingRecords(hostname: string): DnsRecord[] {
    if (isApex(hostname))
      return this.aTargets.map((ip) => ({
        type: 'A',
        name: hostname,
        value: ip,
        purpose: 'routing',
      }));
    return this.cnameTarget
      ? [
          {
            type: 'CNAME',
            name: hostname,
            value: this.cnameTarget,
            purpose: 'routing',
          },
        ]
      : [];
  }

  async attach() {
    return { ref: null };
  }

  async status(hostname: string): Promise<ProviderStatus> {
    const routed = await this.pointsHere(hostname);
    const probe = await probeStorefront(hostname, this.fetchImpl);
    if (probe.ok) return { routed: true, ssl: 'active' };
    return {
      routed,
      ssl: 'pending',
      message: routed
        ? `DNS is set. ${probe.message} Ojalanta support finishes the setup; this can take a day.`
        : probe.message,
    };
  }

  async detach() {
    // Nothing to undo here: support removes the hostname from the hosting.
  }

  private async pointsHere(hostname: string): Promise<boolean> {
    const expected = this.routingRecords(hostname);
    if (!expected.length) return false;
    if (expected[0]!.type === 'CNAME')
      return (await this.dns.cname(hostname)).includes(expected[0]!.value);
    const ips = await this.dns.a(hostname);
    return ips.length > 0 && ips.every((ip) => this.aTargets.includes(ip));
  }
}
