import type { DnsRecord } from 'src/infrastructure/database/models/vendor-domain.model';
import { isApex } from '../hostname';
import {
  DomainProvider,
  DomainProviderError,
  ProviderStatus,
} from './domain-provider';
import { probeStorefront } from './storefront-probe';

/**
 * The storefront's Vercel project (REST API). Needs VERCEL_TOKEN and
 * VERCEL_PROJECT_ID, and VERCEL_TEAM_ID when the project belongs to a team.
 * Vercel issues the certificate once DNS points at it; the HTTPS probe then
 * confirms the shop answers on the hostname.
 *
 * Endpoints: POST /v10/projects/:id/domains, GET /v9/projects/:id/domains/:d,
 * POST /v9/projects/:id/domains/:d/verify, DELETE /v9/projects/:id/domains/:d,
 * GET /v6/domains/:d/config.
 */
export class VercelDomainProvider implements DomainProvider {
  readonly name = 'vercel';

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    if (!env.VERCEL_TOKEN || !env.VERCEL_PROJECT_ID) {
      throw new Error(
        'DOMAIN_PROVIDER=vercel needs VERCEL_TOKEN and VERCEL_PROJECT_ID',
      );
    }
  }

  routingRecords(hostname: string): DnsRecord[] {
    return isApex(hostname)
      ? [
          {
            type: 'A',
            name: hostname,
            value:
              this.env.DOMAIN_A_TARGET?.split(',')[0]?.trim() || '76.76.21.21',
            purpose: 'routing',
          },
        ]
      : [
          {
            type: 'CNAME',
            name: hostname,
            value:
              this.env.DOMAIN_CNAME_TARGET?.trim() || 'cname.vercel-dns.com',
            purpose: 'routing',
          },
        ];
  }

  async attach(hostname: string) {
    const res = await this.call(
      'POST',
      `/v10/projects/${this.project}/domains`,
      { name: hostname },
    );
    if (
      res.status === 409 ||
      res.body?.error?.code === 'domain_already_in_use'
    ) {
      // Already on this project is fine; on someone else's Vercel project it needs their TXT
      const existing = await this.call(
        'GET',
        `/v9/projects/${this.project}/domains/${hostname}`,
      );
      if (existing.status === 200)
        return {
          ref: hostname,
          records: this.verificationRecords(existing.body),
        };
      throw new DomainProviderError(
        'This domain is connected to another Vercel project. Remove it there first.',
      );
    }
    if (res.status >= 300)
      throw new DomainProviderError(
        this.errorText(res.body, 'Could not add the domain to the storefront.'),
      );
    return { ref: hostname, records: this.verificationRecords(res.body) };
  }

  async status(hostname: string): Promise<ProviderStatus> {
    let domain = await this.call(
      'GET',
      `/v9/projects/${this.project}/domains/${hostname}`,
    );
    if (domain.status === 404) {
      await this.attach(hostname);
      domain = await this.call(
        'GET',
        `/v9/projects/${this.project}/domains/${hostname}`,
      );
    }
    if (domain.status >= 300)
      throw new DomainProviderError(
        this.errorText(
          domain.body,
          'Could not read the domain from the storefront host.',
        ),
      );
    if (!domain.body?.verified) {
      const v = await this.call(
        'POST',
        `/v9/projects/${this.project}/domains/${hostname}/verify`,
      );
      if (!(v.status < 300 && v.body?.verified)) {
        return {
          routed: false,
          ssl: 'pending',
          records: this.verificationRecords(domain.body),
          message:
            'Add the extra TXT record shown, so the storefront host can confirm the domain.',
        };
      }
    }
    const config = await this.call(
      'GET',
      `/v6/domains/${hostname}/config${this.team ? `?teamId=${this.team}` : ''}`,
      undefined,
      false,
    );
    const routed =
      config.status < 300 ? config.body?.misconfigured === false : false;
    const probe = await probeStorefront(hostname, this.fetchImpl);
    if (probe.ok) return { routed: true, ssl: 'active' };
    return {
      routed,
      ssl: 'pending',
      message: routed
        ? probe.message
        : 'The routing record is not set yet. DNS changes can take a few hours.',
    };
  }

  async detach(hostname: string) {
    const res = await this.call(
      'DELETE',
      `/v9/projects/${this.project}/domains/${hostname}`,
    );
    if (res.status >= 300 && res.status !== 404) {
      throw new DomainProviderError(
        this.errorText(
          res.body,
          'Could not remove the domain from the storefront host.',
        ),
      );
    }
  }

  // ---------------------------------------------------------------------------

  private get project() {
    return encodeURIComponent(this.env.VERCEL_PROJECT_ID!);
  }
  private get team() {
    return this.env.VERCEL_TEAM_ID
      ? encodeURIComponent(this.env.VERCEL_TEAM_ID)
      : '';
  }

  private verificationRecords(body: any): DnsRecord[] {
    const list = Array.isArray(body?.verification) ? body.verification : [];
    return list
      .filter(
        (v: any) =>
          v?.type === 'TXT' &&
          typeof v.domain === 'string' &&
          typeof v.value === 'string',
      )
      .map((v: any) => ({
        type: 'TXT',
        name: v.domain,
        value: v.value,
        purpose: 'host_verification' as const,
      }));
  }

  private errorText(body: any, fallback: string) {
    const m = body?.error?.message;
    return typeof m === 'string' && m
      ? `${fallback} (${m.slice(0, 200)})`
      : fallback;
  }

  private async call(
    method: string,
    path: string,
    json?: unknown,
    withTeam = true,
  ): Promise<{ status: number; body: any }> {
    const url = new URL(`https://api.vercel.com${path}`);
    if (withTeam && this.team)
      url.searchParams.set('teamId', decodeURIComponent(this.team));
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          authorization: `Bearer ${this.env.VERCEL_TOKEN}`,
          ...(json ? { 'content-type': 'application/json' } : {}),
        },
        body: json ? JSON.stringify(json) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new DomainProviderError(
        'The storefront host could not be reached. Try again in a few minutes.',
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new DomainProviderError(
        'The storefront host refused the request (check VERCEL_TOKEN and project access).',
      );
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}
