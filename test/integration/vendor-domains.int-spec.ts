import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeMember, makeProduct } from './fixtures';

/**
 * Custom shop domains: adding (checked hostnames), ownership by TXT record,
 * routing and HTTPS (provider-independent probe), the 72-hour window, primary
 * domain, removal; hostname → shop resolution that only trusts active
 * domains; CORS and API keys from shop domains; and the payment return
 * address, which only uses a domain the checkout's own shop has connected.
 */
describe('custom shop domains', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  const as = async (email: string) => {
    const token = await login(t.app, email);
    return <T extends request.Test>(req: T) =>
      req.set('Authorization', `Bearer ${token}`);
  };
  const base = (shop: any) => `/api/v1/vendors/${shop.vendor.id}/domains`;
  const resolve = (host: string) =>
    http().get(`/api/v1/storefront/hosts/${host}`);
  const txtFor = (d: any) =>
    d.records.find((r: any) => r.purpose === 'ownership');

  /** Owner adds hostname and DNS/HTTPS become ready, as far as the test says. */
  async function connect(shop: any, owner: any, hostname: string) {
    const added = await owner(http().post(base(shop)).send({ hostname }));
    expect(added.status).toBe(201);
    const d = added.body.data;
    const txt = txtFor(d);
    t.dns.txtRecords.set(txt.name, [[txt.value]]);
    t.dns.cnames.set(hostname, ['stores.ojalanta.test']);
    t.storefront.sites.set(hostname, 'ok');
    const checked = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(checked.body.data.status).toBe('active');
    return checked.body.data;
  }

  it('walks a domain from added to connected, one checked step at a time', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);

    const added = await owner(
      http().post(base(shop)).send({ hostname: ' HTTPS://Shop.Adabags.co/ ' }),
    );
    expect(added.status).toBe(201);
    const d = added.body.data;
    expect(d).toMatchObject({
      hostname: 'shop.adabags.co',
      status: 'pending',
      ssl_status: 'pending',
      is_primary: false,
      provider: 'manual',
    });
    expect(d.records).toEqual([
      {
        type: 'TXT',
        name: '_ojalanta.shop.adabags.co',
        value: expect.stringMatching(/^ojalanta-verify=[0-9a-f]{32}$/),
        purpose: 'ownership',
      },
      {
        type: 'CNAME',
        name: 'shop.adabags.co',
        value: 'stores.ojalanta.test',
        purpose: 'routing',
      },
    ]);
    // Not served while pending
    expect((await resolve('shop.adabags.co')).status).toBe(404);

    // 1. No TXT yet
    let c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.status).toBe(200);
    expect(c.body.data).toMatchObject({
      status: 'pending',
      failure_reason: expect.stringMatching(/TXT record was not found/),
    });

    // A wrong token doesn't count
    t.dns.txtRecords.set('_ojalanta.shop.adabags.co', [
      ['ojalanta-verify=not-yours'],
    ]);
    c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.body.data.status).toBe('pending');

    // 2. Ownership proven; DNS not pointed yet
    t.dns.txtRecords.set('_ojalanta.shop.adabags.co', [[txtFor(d).value]]);
    c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.body.data).toMatchObject({
      status: 'verified',
      ssl_status: 'pending',
    });
    expect(c.body.data.verified_at).toBeTruthy();
    expect((await resolve('shop.adabags.co')).status).toBe(404);

    // 3. Pointed, certificate not ready
    t.dns.cnames.set('shop.adabags.co', ['stores.ojalanta.test']);
    t.storefront.sites.set('shop.adabags.co', 'tls');
    c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.body.data).toMatchObject({
      status: 'verified',
      ssl_status: 'pending',
      failure_reason: expect.stringMatching(/certificate/),
    });

    // Someone else's site on that address doesn't count either
    t.storefront.sites.set('shop.adabags.co', 'other');
    c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.body.data.status).toBe('verified');

    // 4. HTTPS works and the storefront answers: connected, and the first one is the main address
    t.storefront.sites.set('shop.adabags.co', 'ok');
    c = await owner(http().post(`${base(shop)}/${d.id}/check`));
    expect(c.body.data).toMatchObject({
      status: 'active',
      ssl_status: 'active',
      is_primary: true,
      failure_reason: null,
    });

    const r = await resolve('shop.adabags.co');
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({
      vendor_id: shop.vendor.id,
      vendor_slug: shop.vendor.slug,
      hostname: 'shop.adabags.co',
      primary_hostname: 'shop.adabags.co',
    });
    // Case and trailing dot don't matter
    expect((await resolve('SHOP.adabags.co.')).body.data.vendor_id).toBe(
      shop.vendor.id,
    );

    const events = await owner(http().get(`${base(shop)}/${d.id}/events`));
    expect(events.body.data.map((e: any) => e.type)).toEqual([
      'active',
      'verified',
      'added',
    ]);

    // The public design tells the storefront the canonical domain
    expect(
      (await http().get(`/api/v1/vendors/${shop.vendor.id}/storefront-design`))
        .body.data.primary_domain,
    ).toBe('shop.adabags.co');
  });

  it('refuses hostnames that cannot be a shop domain', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    for (const [hostname, msg] of [
      ['localhost', /full domain|can't be connected/],
      ['10.0.0.1', /IP addresses/],
      ['evil.ojalanta.com', /ojalanta\.com/],
      ['myshop.vercel.app', /vercel\.app/],
      ['*.adabags.co', /Wildcard/],
      ['not a domain', /not a valid/],
    ] as const) {
      const res = await owner(http().post(base(shop)).send({ hostname }));
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([
        { field: 'hostname', message: expect.stringMatching(msg) },
      ]);
    }
    expect((await owner(http().post(base(shop)).send({}))).status).toBe(400);

    await owner(http().post(base(shop)).send({ hostname: 'adabags.shop' }));
    const again = await owner(
      http().post(base(shop)).send({ hostname: 'https://AdaBags.shop' }),
    );
    expect(again.status).toBe(409);

    for (let i = 0; i < 4; i++)
      await owner(
        http()
          .post(base(shop))
          .send({ hostname: `s${i}.adabags.shop` }),
      );
    const sixth = await owner(
      http().post(base(shop)).send({ hostname: 'six.adabags.shop' }),
    );
    expect(sixth.status).toBe(400);
    expect(sixth.body.message).toMatch(/up to 5/);
  });

  it('lets only the owner change domains, and nobody else see them', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const added = await owner(
      http().post(base(shop)).send({ hostname: 'team.adabags.co' }),
    );
    const id = added.body.data.id;

    const staff = await makeMember(t.sequelize, shop.vendor.id, [
      'store:update',
      'product:create',
    ]);
    const member = await as(staff.email);
    expect((await member(http().get(base(shop)))).status).toBe(200);
    for (const req of [
      () => http().post(base(shop)).send({ hostname: 'x.adabags.co' }),
      () => http().post(`${base(shop)}/${id}/check`),
      () => http().post(`${base(shop)}/${id}/primary`),
      () => http().delete(`${base(shop)}/${id}`),
    ]) {
      expect((await member(req())).status).toBe(403);
    }

    const other = await makeProduct(t.sequelize);
    const stranger = await as(other.owner.email);
    expect((await stranger(http().get(base(shop)))).status).toBe(404);
    expect((await stranger(http().delete(`${base(shop)}/${id}`))).status).toBe(
      404,
    );
    // Another business's domain id through your own business: not found
    expect(
      (await stranger(http().post(`${base(other)}/${id}/check`))).status,
    ).toBe(404);
    expect((await http().get(base(shop))).status).toBe(401);
  });

  it("can't take another shop's domain, and the real owner wins over squatters", async () => {
    const real = await makeProduct(t.sequelize);
    const squatter = await makeProduct(t.sequelize);
    const realOwner = await as(real.owner.email);
    const squatOwner = await as(squatter.owner.email);

    // Squatter claims first, but can't prove it
    const claim = await squatOwner(
      http().post(base(squatter)).send({ hostname: 'brand.example-shop.ng' }),
    );
    expect(claim.status).toBe(201);
    // The real owner adds it too and proves it
    await connect(real, realOwner, 'brand.example-shop.ng');

    const after = await squatOwner(http().get(base(squatter)));
    expect(after.body.data.domains[0]).toMatchObject({
      status: 'failed',
      failure_reason: expect.stringMatching(/another shop/),
    });
    // Even with the real owner's TXT published, the squatter's check can't take it
    const retry = await squatOwner(
      http().post(`${base(squatter)}/${claim.body.data.id}/check`),
    );
    expect(retry.body.data.status).not.toBe('active');
    // And nobody can add it once it's proven
    const late = await squatOwner(
      http()
        .post(base(squatter))
        .send({ hostname: 'other.brand.example-shop.ng' }),
    );
    expect(late.status).toBe(201);
    const third = await makeProduct(t.sequelize);
    const thirdOwner = await as(third.owner.email);
    expect(
      (
        await thirdOwner(
          http().post(base(third)).send({ hostname: 'brand.example-shop.ng' }),
        )
      ).status,
    ).toBe(409);

    expect((await resolve('brand.example-shop.ng')).body.data.vendor_id).toBe(
      real.vendor.id,
    );
  });

  it('moves the main address, and stops serving removed domains and shops that can’t sell', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const first = await connect(shop, owner, 'adaware.com');
    expect(first.is_primary).toBe(true);
    expect(first.records.find((r: any) => r.purpose === 'routing')).toEqual({
      type: 'A',
      name: 'adaware.com',
      value: '203.0.113.10',
      purpose: 'routing',
    });
    t.dns.aRecords.set('www.adaware.com', ['203.0.113.10']);
    const second = await connect(shop, owner, 'www.adaware.com');
    expect(second.is_primary).toBe(false);
    expect((await resolve('www.adaware.com')).body.data).toMatchObject({
      hostname: 'www.adaware.com',
      primary_hostname: 'adaware.com',
    });

    // A domain still being set up can't be the main address
    const pending = await owner(
      http().post(base(shop)).send({ hostname: 'shop.adaware.com' }),
    );
    expect(
      (
        await owner(
          http().post(`${base(shop)}/${pending.body.data.id}/primary`),
        )
      ).status,
    ).toBe(400);

    const moved = await owner(
      http().post(`${base(shop)}/${second.id}/primary`),
    );
    expect(moved.body.data.is_primary).toBe(true);
    const list = (await owner(http().get(base(shop)))).body.data.domains;
    expect(
      list.filter((d: any) => d.is_primary).map((d: any) => d.hostname),
    ).toEqual(['www.adaware.com']);
    expect((await resolve('adaware.com')).body.data.primary_hostname).toBe(
      'www.adaware.com',
    );

    // Back to the Ojalanta address as canonical; domains keep serving
    await owner(http().delete(`${base(shop)}/primary`));
    expect(
      (await resolve('adaware.com')).body.data.primary_hostname,
    ).toBeNull();

    // Removed: stops answering at once
    expect(
      (await owner(http().delete(`${base(shop)}/${first.id}`))).status,
    ).toBe(200);
    expect((await resolve('adaware.com')).status).toBe(404);
    // And the hostname is free for its next owner
    expect(
      await m().VendorDomainModel.count({ where: { hostname: 'adaware.com' } }),
    ).toBe(0);

    // A shop that can't sell isn't served on its domains
    await shop.vendor.update({ status: 'suspended' });
    t.app
      .get(
        (await import('src/modules/vendor/domains/domains.service'))
          .DomainsService,
      )
      .invalidate();
    expect((await resolve('www.adaware.com')).status).toBe(404);
    await shop.vendor.update({ status: 'active' });
  });

  it('gives up after 72 hours, and "check again" starts a new window', async () => {
    const { DomainsService } = await import(
      'src/modules/vendor/domains/domains.service'
    );
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    const added = await owner(
      http().post(base(shop)).send({ hostname: 'late.adabags.co' }),
    );
    const row = await m().VendorDomainModel.findByPk(added.body.data.id);
    expect(row.check_until.getTime() - Date.now()).toBeGreaterThan(
      71 * 3600_000,
    );
    await row.update({ check_until: new Date(Date.now() - 1000) });

    await t.app.get(DomainsService).checkDue();
    await row.reload();
    expect(row.status).toBe('failed');
    expect(row.failure_reason).toMatch(/72 hours/);

    const txt = txtFor(added.body.data);
    t.dns.txtRecords.set(txt.name, [[txt.value]]);
    const again = await owner(http().post(`${base(shop)}/${row.id}/check`));
    expect(again.body.data.status).toBe('verified');
    expect(new Date(again.body.data.check_until).getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it('lets browsers on connected shop domains call the API, and no others', async () => {
    const shop = await makeProduct(t.sequelize);
    const owner = await as(shop.owner.email);
    await connect(shop, owner, 'cors.adabags.co');
    const { DomainsService } = await import(
      'src/modules/vendor/domains/domains.service'
    );
    t.app.get(DomainsService).invalidate();

    const pre = (origin: string) =>
      http()
        .options('/api/v1/categories')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'GET');
    expect(
      (await pre('https://cors.adabags.co')).headers[
        'access-control-allow-origin'
      ],
    ).toBe('https://cors.adabags.co');
    expect(
      (await pre('http://cors.adabags.co')).headers[
        'access-control-allow-origin'
      ],
    ).toBeUndefined();
    expect(
      (await pre('https://evil.example')).headers[
        'access-control-allow-origin'
      ],
    ).toBeUndefined();

    // A platform key limited to ojalanta.example also works from connected shop domains
    const { ApiClientService } = await import(
      'src/modules/api-clients/api-client.service'
    );
    const clients = t.app.get(ApiClientService);
    const platform = await clients.create(
      null,
      { name: 'storefront', allowed_origins: ['https://ojalanta.example'] },
      null,
    );
    const get = (key: string, origin: string) =>
      http()
        .get('/api/v1/categories')
        .set('X-Client-Key', key)
        .set('Origin', origin);
    expect(
      (await get(platform.publishable_key, 'https://cors.adabags.co')).status,
    ).toBe(200);
    expect(
      (await get(platform.publishable_key, 'https://evil.example')).status,
    ).toBe(403);

    // Another vendor's key doesn't become usable from this shop's domain
    const other = await makeProduct(t.sequelize);
    const theirs = await clients.create(
      other.vendor.id,
      { name: 'theirs', allowed_origins: ['https://theirs.example'] },
      null,
    );
    expect(
      (await get(theirs.publishable_key, 'https://cors.adabags.co')).status,
    ).toBe(403);
    const mine = await clients.create(
      shop.vendor.id,
      { name: 'mine', allowed_origins: ['https://mine.example'] },
      null,
    );
    expect(
      (await get(mine.publishable_key, 'https://cors.adabags.co')).status,
    ).toBe(200);
  });

  it("sends shoppers back to the shop's domain after paying, only when it's that shop's", async () => {
    const { runWithRequestContext } = await import(
      'src/shared/logging/request-context'
    );
    const { CartService } = await import(
      'src/modules/storefront/cart/cart.service'
    );
    const { OrderService } = await import(
      'src/modules/vendor/orders/order.service'
    );
    const shop = await makeProduct(t.sequelize, { price: 5000, stock: 50 });
    const owner = await as(shop.owner.email);
    await connect(shop, owner, 'pay.adabags.co');
    const elsewhere = await makeProduct(t.sequelize);
    await connect(
      elsewhere,
      await as(elsewhere.owner.email),
      'pay.someoneelse.co',
    );

    const checkoutFrom = async (origin: string | undefined) => {
      const buyer = await makeCustomer(t.sequelize);
      await t.app.get(CartService).addToCart(buyer.customer.id, {
        product_id: shop.product.id,
        product_variant_id: shop.variant.id,
        store_id: shop.store.id,
        quantity: 1,
      } as any);
      await runWithRequestContext({ requestId: 'test', origin }, () =>
        t.app
          .get(OrderService)
          .createCheckoutFromCart(
            buyer.customer.id,
            buyer.address.id,
            randomUUID(),
          ),
      );
      return t.flutterwave.pages[t.flutterwave.pages.length - 1].redirectUrl;
    };

    expect(await checkoutFrom('https://pay.adabags.co')).toBe(
      'https://pay.adabags.co/checkout/callback',
    );
    const fallback = `${process.env.APP_URL}/checkout/callback`;
    expect(await checkoutFrom(undefined)).toBe(fallback);
    expect(await checkoutFrom('https://evil.example')).toBe(fallback);
    expect(await checkoutFrom('http://pay.adabags.co')).toBe(fallback);
    // Another shop's connected domain can't receive this shop's checkout
    expect(await checkoutFrom('https://pay.someoneelse.co')).toBe(fallback);
  });
});
