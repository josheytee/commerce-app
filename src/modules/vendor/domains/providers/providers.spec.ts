import { ManualDomainProvider } from './manual.provider';
import { DomainProviderError } from './domain-provider';
import { probeStorefront } from './storefront-probe';
import { VercelDomainProvider } from './vercel.provider';

type Call = { method: string; url: string; body?: any; auth?: string };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** A scripted Vercel API: answers by "METHOD path", records every call. */
function fakeVercel(
  routes: Record<string, () => Response>,
  sites: Record<string, 'ok' | 'down'> = {},
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== 'api.vercel.com') {
      if (sites[url.hostname] === 'ok')
        return json(200, { app: 'ojalanta-storefront', host: url.hostname });
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ENOTFOUND' },
      });
    }
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      url: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init?.headers as any)?.authorization,
    });
    const route = routes[`${method} ${url.pathname}`];
    return route
      ? route()
      : json(404, { error: { code: 'not_found', message: 'nope' } });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const env = {
  VERCEL_TOKEN: 'tok',
  VERCEL_PROJECT_ID: 'prj_1',
  VERCEL_TEAM_ID: 'team_1',
} as any;

describe('VercelDomainProvider', () => {
  it('needs its credentials', () => {
    expect(() => new VercelDomainProvider({} as any)).toThrow(/VERCEL_TOKEN/);
  });

  it('gives Vercel routing records for apex domains and subdomains', () => {
    const p = new VercelDomainProvider(env, fakeVercel({}).fetchImpl);
    expect(p.routingRecords('adabags.com')).toEqual([
      {
        type: 'A',
        name: 'adabags.com',
        value: '76.76.21.21',
        purpose: 'routing',
      },
    ]);
    expect(p.routingRecords('shop.adabags.com')).toEqual([
      {
        type: 'CNAME',
        name: 'shop.adabags.com',
        value: 'cname.vercel-dns.com',
        purpose: 'routing',
      },
    ]);
  });

  it('adds the domain to the project (with the team), passing on any TXT Vercel wants', async () => {
    const v = fakeVercel({
      'POST /v10/projects/prj_1/domains': () =>
        json(200, {
          name: 'shop.adabags.com',
          verified: false,
          verification: [
            {
              type: 'TXT',
              domain: '_vercel.adabags.com',
              value: 'vc-domain-verify=x',
              reason: 'pending',
            },
          ],
        }),
    });
    const p = new VercelDomainProvider(env, v.fetchImpl);
    const out = await p.attach('shop.adabags.com');
    expect(v.calls[0]).toMatchObject({
      method: 'POST',
      url: '/v10/projects/prj_1/domains?teamId=team_1',
      body: { name: 'shop.adabags.com' },
      auth: 'Bearer tok',
    });
    expect(out).toEqual({
      ref: 'shop.adabags.com',
      records: [
        {
          type: 'TXT',
          name: '_vercel.adabags.com',
          value: 'vc-domain-verify=x',
          purpose: 'host_verification',
        },
      ],
    });
  });

  it('treats "already on this project" as attached, and another project as an error', async () => {
    const mine = fakeVercel({
      'POST /v10/projects/prj_1/domains': () =>
        json(409, { error: { code: 'domain_already_in_use' } }),
      'GET /v9/projects/prj_1/domains/shop.adabags.com': () =>
        json(200, { name: 'shop.adabags.com', verified: true }),
    });
    expect(
      await new VercelDomainProvider(env, mine.fetchImpl).attach(
        'shop.adabags.com',
      ),
    ).toEqual({ ref: 'shop.adabags.com', records: [] });

    const theirs = fakeVercel({
      'POST /v10/projects/prj_1/domains': () =>
        json(409, { error: { code: 'domain_already_in_use' } }),
    });
    await expect(
      new VercelDomainProvider(env, theirs.fetchImpl).attach(
        'shop.adabags.com',
      ),
    ).rejects.toThrow(/another Vercel project/);
  });

  it('reports bad credentials and outages as provider errors', async () => {
    const denied = fakeVercel({
      'POST /v10/projects/prj_1/domains': () =>
        json(403, { error: { code: 'forbidden' } }),
    });
    await expect(
      new VercelDomainProvider(env, denied.fetchImpl).attach('a.adabags.com'),
    ).rejects.toBeInstanceOf(DomainProviderError);
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(
      new VercelDomainProvider(env, down).attach('a.adabags.com'),
    ).rejects.toThrow(/could not be reached/);
  });

  it('is active only when Vercel has it configured and the shop answers over HTTPS', async () => {
    const routes = {
      'GET /v9/projects/prj_1/domains/shop.adabags.com': () =>
        json(200, { name: 'shop.adabags.com', verified: true }),
      'GET /v6/domains/shop.adabags.com/config': () =>
        json(200, { misconfigured: false }),
    };
    const notYet = fakeVercel(routes, {});
    expect(
      await new VercelDomainProvider(env, notYet.fetchImpl).status(
        'shop.adabags.com',
      ),
    ).toMatchObject({ routed: true, ssl: 'pending' });
    const live = fakeVercel(routes, { 'shop.adabags.com': 'ok' });
    expect(
      await new VercelDomainProvider(env, live.fetchImpl).status(
        'shop.adabags.com',
      ),
    ).toEqual({ routed: true, ssl: 'active' });

    const unverified = fakeVercel({
      'GET /v9/projects/prj_1/domains/shop.adabags.com': () =>
        json(200, {
          verified: false,
          verification: [
            { type: 'TXT', domain: '_vercel.adabags.com', value: 'v=1' },
          ],
        }),
      'POST /v9/projects/prj_1/domains/shop.adabags.com/verify': () =>
        json(400, { error: { code: 'unverified' } }),
    });
    const s = await new VercelDomainProvider(env, unverified.fetchImpl).status(
      'shop.adabags.com',
    );
    expect(s).toMatchObject({
      routed: false,
      ssl: 'pending',
      records: [{ type: 'TXT', name: '_vercel.adabags.com' }],
    });
  });

  it('removes the domain, and a missing one is fine', async () => {
    const v = fakeVercel({
      'DELETE /v9/projects/prj_1/domains/shop.adabags.com': () => json(200, {}),
    });
    await new VercelDomainProvider(env, v.fetchImpl).detach('shop.adabags.com');
    expect(v.calls[0]).toMatchObject({
      method: 'DELETE',
      url: '/v9/projects/prj_1/domains/shop.adabags.com?teamId=team_1',
    });
    await new VercelDomainProvider(env, fakeVercel({}).fetchImpl).detach(
      'gone.adabags.com',
    );
  });
});

describe('ManualDomainProvider', () => {
  const dns = {
    txt: async () => [],
    cname: async (h: string) =>
      h === 'shop.adabags.com' ? ['stores.ojalanta.test'] : [],
    a: async () => ['203.0.113.10'],
  };
  const menv = {
    DOMAIN_CNAME_TARGET: 'Stores.Ojalanta.test.',
    DOMAIN_A_TARGET: '203.0.113.10, 203.0.113.11',
  } as any;

  it('shows the configured routing records, or none when unset', () => {
    const p = new ManualDomainProvider(dns, menv);
    expect(p.routingRecords('shop.adabags.com')).toEqual([
      {
        type: 'CNAME',
        name: 'shop.adabags.com',
        value: 'stores.ojalanta.test',
        purpose: 'routing',
      },
    ]);
    expect(p.routingRecords('adabags.com').map((r) => r.value)).toEqual([
      '203.0.113.10',
      '203.0.113.11',
    ]);
    expect(
      new ManualDomainProvider(dns, {} as any).routingRecords(
        'shop.adabags.com',
      ),
    ).toEqual([]);
  });

  it('is routed when DNS points here, active when HTTPS answers', async () => {
    const down = fakeVercel({}, {}).fetchImpl;
    expect(
      await new ManualDomainProvider(dns, menv, down).status(
        'shop.adabags.com',
      ),
    ).toMatchObject({
      routed: true,
      ssl: 'pending',
      message: expect.stringMatching(/support/),
    });
    expect(
      await new ManualDomainProvider(dns, menv, down).status(
        'other.adabags.com',
      ),
    ).toMatchObject({ routed: false, ssl: 'pending' });
    const up = fakeVercel({}, { 'shop.adabags.com': 'ok' }).fetchImpl;
    expect(
      await new ManualDomainProvider(dns, menv, up).status('shop.adabags.com'),
    ).toEqual({ routed: true, ssl: 'active' });
  });
});

describe('probeStorefront', () => {
  const answer = (status: number, body: unknown) =>
    (async () => json(status, body)) as unknown as typeof fetch;
  it('needs the storefront itself, on that hostname, over HTTPS', async () => {
    expect(
      await probeStorefront(
        'a.adabags.com',
        answer(200, { app: 'ojalanta-storefront', host: 'a.adabags.com' }),
      ),
    ).toEqual({ ok: true });
    expect(
      (
        await probeStorefront(
          'a.adabags.com',
          answer(200, { app: 'ojalanta-storefront', host: 'b.adabags.com' }),
        )
      ).ok,
    ).toBe(false);
    expect(
      (await probeStorefront('a.adabags.com', answer(200, { hello: 1 }))).ok,
    ).toBe(false);
    expect(
      await probeStorefront('a.adabags.com', answer(308, {})),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/HTTP 308/) });
    const tls = (async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'CERT_HAS_EXPIRED' },
      });
    }) as unknown as typeof fetch;
    expect(await probeStorefront('a.adabags.com', tls)).toMatchObject({
      ok: false,
      tls: true,
    });
  });
});
