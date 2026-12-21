import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, makeProduct } from './fixtures';
import { CartService } from 'src/modules/storefront/cart/cart.service';
import { OrderService } from 'src/modules/vendor/orders/order.service';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';
import { NotificationService } from 'src/modules/notifications/notification.service';

describe('digital downloads and stuck payments', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  let cart: CartService;
  let orders: OrderService;
  let payments: CheckoutPaymentService;
  const m = () => t.sequelize.models as any;
  const as = (token: string) => (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
    cart = t.app.get(CartService);
    orders = t.app.get(OrderService);
    payments = t.app.get(CheckoutPaymentService);
  });
  afterAll(async () => t?.close());

  /** A published digital product; the vendor's token to manage it. */
  async function digitalShop(price = 5000) {
    const shop = await makeProduct(t.sequelize, { price, stock: 100 });
    await shop.product.update({ product_type: 'digital' });
    const token = await login(t.app, shop.owner.email);
    const files = `/api/v1/vendors/${shop.vendor.id}/products/${shop.product.id}/files`;
    return { ...shop, token, files };
  }

  const upload = (
    shop: Awaited<ReturnType<typeof digitalShop>>,
    body: Buffer,
    name: string,
    variantId = shop.variant.id,
  ) =>
    as(shop.token)(http().post(`${shop.files}/variants/${variantId}`)).attach(
      'file',
      body,
      {
        filename: name,
        contentType: 'application/pdf',
      },
    );

  /** A customer puts the variant in their cart and checks out (unpaid). */
  async function checkout(shop: { product: any; variant: any; store: any }) {
    const buyer = await makeCustomer(t.sequelize);
    await cart.addToCart(buyer.customer.id, {
      product_id: shop.product.id,
      product_variant_id: shop.variant.id,
      store_id: shop.store.id,
      quantity: 1,
    } as any);
    const result = await orders.createCheckoutFromCart(
      buyer.customer.id,
      buyer.address.id,
      randomUUID(),
    );
    const order = await m().OrderModel.findOne({
      where: { checkout_session_id: result.checkout_session.id },
    });
    return {
      buyer,
      order,
      session: result.checkout_session,
      token: await login(t.app, buyer.user.email),
    };
  }

  describe('vendor files', () => {
    it('adds, lists and removes files per variant, on digital products only', async () => {
      const shop = await digitalShop();
      const up = await upload(
        shop,
        Buffer.from('%PDF-1.4 the guide'),
        'Guide é.pdf',
      );
      expect(up.status).toBe(201);
      expect(up.body.data).toMatchObject({
        variant_id: shop.variant.id,
        file_name: 'Guide é.pdf',
        size_bytes: 18,
      });
      expect(up.body.data.storage_key).toBeUndefined();

      const list = await as(shop.token)(http().get(shop.files));
      expect(list.body.data.map((f: any) => f.file_name)).toEqual([
        'Guide é.pdf',
      ]);

      const empty = await as(shop.token)(
        http().post(`${shop.files}/variants/${shop.variant.id}`),
      );
      expect(empty.status).toBe(400);

      const removed = await as(shop.token)(
        http().delete(`${shop.files}/${up.body.data.id}`),
      );
      expect(removed.status).toBe(200);
      expect((await as(shop.token)(http().get(shop.files))).body.data).toEqual(
        [],
      );

      // A physical product has nothing to download
      await shop.product.update({ product_type: 'simple' });
      expect((await upload(shop, Buffer.from('x'), 'x.pdf')).status).toBe(400);
    });

    it("other businesses can't see or change them", async () => {
      const shop = await digitalShop();
      const other = await digitalShop();
      const res = await as(other.token)(http().get(shop.files));
      expect([403, 404]).toContain(res.status);
      const up = await as(other.token)(
        http().post(`${shop.files}/variants/${shop.variant.id}`),
      ).attach('file', Buffer.from('x'), 'x.pdf');
      expect([403, 404]).toContain(up.status);
    });
  });

  describe('buying and downloading', () => {
    it("won't sell a digital item that has no file yet", async () => {
      const shop = await digitalShop();
      await expect(checkout(shop)).rejects.toThrow(/hasn't added its download/);
    });

    it('completes the order when paid, emails the buyer, and serves the file as often as they like', async () => {
      const shop = await digitalShop(8000);
      await upload(shop, Buffer.from('%PDF-1.4 chapter one'), 'Book.pdf');
      const { order, token } = await checkout(shop);

      // Not paid yet: downloads closed
      const early = await as(token)(
        http().get(`/api/v1/orders/${order.id}/downloads`),
      );
      expect(early.body.data).toMatchObject({
        available: false,
        reason: expect.stringMatching(/payment/),
      });

      t.mail.sent = [];
      await payments.handleWebhook(t.flutterwave.pay('successful').id);
      await order.reload();
      expect(order.status).toBe('completed');
      expect(
        await m().VendorLedgerEntryModel.count({
          where: { order_id: order.id, type: 'sale' },
        }),
      ).toBe(1);
      await t.app.get(NotificationService).sweep();
      const confirmed = t.mail.sent.find((e) => /confirmed/.test(e.subject));
      expect(confirmed?.text).toContain('Your downloads are ready');
      expect(confirmed?.text).toContain(`/customer/orders/${order.id}`);

      const list = await as(token)(
        http().get(`/api/v1/orders/${order.id}/downloads`),
      );
      expect(list.body.data.available).toBe(true);
      const [item] = list.body.data.items;
      expect(item.files.map((f: any) => f.file_name)).toEqual(['Book.pdf']);

      for (let i = 1; i <= 2; i++) {
        const link = await as(token)(
          http().post(
            `/api/v1/orders/${order.id}/downloads/${item.files[0].id}/link`,
          ),
        );
        expect(link.status).toBe(200);
        expect(link.body.data.path).toMatch(/^\/api\/v1\/downloads\/[\w-]+$/);
        const file = await http()
          .get(link.body.data.path)
          .buffer(true)
          .parse((res, cb) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
          });
        expect(file.status).toBe(200);
        expect(file.headers['content-disposition']).toContain(
          'attachment; filename="Book.pdf"',
        );
        expect(file.headers['cache-control']).toContain('no-store');
        expect((file.body as Buffer).toString()).toBe('%PDF-1.4 chapter one');
      }
      const delivery = await m().DigitalDeliveryModel.findOne({
        where: { order_item_id: item.order_item_id },
      });
      expect(delivery).toMatchObject({
        download_count: 2,
        status: 'delivered',
      });
    });

    it('links expire, belong to the buyer, and close if the order is refunded', async () => {
      const shop = await digitalShop();
      await upload(shop, Buffer.from('%PDF secret'), 'Secret.pdf');
      const { order, token } = await checkout(shop);
      await payments.handleWebhook(t.flutterwave.pay('successful').id);
      const fileId = (
        await m().DigitalFileModel.findOne({
          where: { variant_id: shop.variant.id },
        })
      ).id;

      // Another customer can't see the order or make links to it
      const stranger = await makeCustomer(t.sequelize);
      const strangerToken = await login(t.app, stranger.user.email);
      expect(
        (
          await as(strangerToken)(
            http().get(`/api/v1/orders/${order.id}/downloads`),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await as(strangerToken)(
            http().post(`/api/v1/orders/${order.id}/downloads/${fileId}/link`),
          )
        ).status,
      ).toBe(404);
      // Nor can anyone without signing in
      expect(
        (
          await http().post(
            `/api/v1/orders/${order.id}/downloads/${fileId}/link`,
          )
        ).status,
      ).toBe(401);

      const link = await as(token)(
        http().post(`/api/v1/orders/${order.id}/downloads/${fileId}/link`),
      );
      expect(
        (await http().get('/api/v1/downloads/not-a-real-token-at-all-123'))
          .status,
      ).toBe(404);

      // Only the hash is stored
      const stored = await m().DigitalDownloadLinkModel.findOne({
        order: [['id', 'DESC']],
      });
      expect(link.body.data.path).not.toContain(stored.token_hash);

      await stored.update({ expires_at: new Date(Date.now() - 1000) });
      expect((await http().get(link.body.data.path)).status).toBe(410);

      const fresh = await as(token)(
        http().post(`/api/v1/orders/${order.id}/downloads/${fileId}/link`),
      );
      await order.reload();
      await order.update({ status: 'refunded' });
      expect((await http().get(fresh.body.data.path)).status).toBe(403);
      const closed = await as(token)(
        http().get(`/api/v1/orders/${order.id}/downloads`),
      );
      expect(closed.body.data).toMatchObject({
        available: false,
        reason: expect.stringMatching(/refunded/),
      });
    });

    it('a file is only for buyers of its variant', async () => {
      const shop = await digitalShop();
      await upload(shop, Buffer.from('%PDF a'), 'A.pdf');
      const otherVariant = await m().ProductVariantModel.create({
        product_id: shop.product.id,
        store_id: shop.store.id,
        vendor_id: shop.vendor.id,
        sku: `B-${randomUUID().slice(0, 6)}`,
        name: 'Audio edition',
        price: 7000,
      });
      const audio = await upload(
        shop,
        Buffer.from('ID3 audio'),
        'Audio.mp3',
        otherVariant.id,
      );
      expect(audio.status).toBe(201);

      const { order, token } = await checkout(shop);
      await payments.handleWebhook(t.flutterwave.pay('successful').id);
      const list = await as(token)(
        http().get(`/api/v1/orders/${order.id}/downloads`),
      );
      expect(
        list.body.data.items[0].files.map((f: any) => f.file_name),
      ).toEqual(['A.pdf']);
      const res = await as(token)(
        http().post(
          `/api/v1/orders/${order.id}/downloads/${audio.body.data.id}/link`,
        ),
      );
      expect(res.status).toBe(404);
    });
  });

  describe('orders stuck on awaiting payment', () => {
    it('the buyer checks: a payment Flutterwave has confirms the order at once', async () => {
      const shop = await makeProduct(t.sequelize, { price: 4000 });
      const { order, token } = await checkout(shop);
      const before = await as(token)(
        http().post(`/api/v1/orders/${order.id}/check-payment`),
      );
      expect(before.body.data).toMatchObject({ payment_status: 'pending' });

      t.flutterwave.pay('successful'); // paid, but no webhook arrived
      const after = await as(token)(
        http().post(`/api/v1/orders/${order.id}/check-payment`),
      );
      expect(after.status).toBe(200);
      expect(after.body.data).toMatchObject({
        payment_status: 'paid',
        outcome: 'confirmed',
      });
      await order.reload();
      expect(order.status).toBe('confirmed');

      const stranger = await login(
        t.app,
        (await makeCustomer(t.sequelize)).user.email,
      );
      expect(
        (
          await as(stranger)(
            http().post(`/api/v1/orders/${order.id}/check-payment`),
          )
        ).status,
      ).toBe(404);
    });

    it('a payment that failed to apply is retried by the sweep and listed for staff until then', async () => {
      const admin = await makeCustomer(t.sequelize);
      process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
      const adminToken = await login(t.app, admin.user.email);
      try {
        const shop = await makeProduct(t.sequelize, { price: 3000 });
        const { order, session } = await checkout(shop);
        const tx = t.flutterwave.pay('successful');
        // As if applying it had failed (like the digital delivery bug)
        await m().PaymentEventModel.create({
          provider: 'flutterwave',
          source: 'redirect',
          provider_event_id: `${tx.id}:successful`,
          tx_ref: tx.tx_ref,
          transaction_id: String(tx.id),
          status: 'successful',
          amount: String(tx.amount),
          currency: 'NGN',
          error: 'notNull Violation: something',
        });

        const list = await as(adminToken)(
          http().get('/api/v1/admin/payments/problems'),
        );
        expect(list.status).toBe(200);
        const problem = list.body.data.find((p: any) => p.tx_ref === tx.tx_ref);
        expect(problem).toMatchObject({
          kind: 'not_applied',
          checkout: {
            checkout_reference: session.checkout_reference,
            payment_status: 'pending',
          },
          orders: [expect.objectContaining({ id: order.id })],
        });

        // Not for vendors or customers
        const vendorToken = await login(t.app, shop.owner.email);
        expect(
          (await as(vendorToken)(http().get('/api/v1/admin/payments/problems')))
            .status,
        ).toBe(403);

        expect(await payments.retryFailed()).toBeGreaterThanOrEqual(1);
        await order.reload();
        expect(order.status).toBe('confirmed');
        const after = await as(adminToken)(
          http().get('/api/v1/admin/payments/problems'),
        );
        expect(
          after.body.data.find((p: any) => p.tx_ref === tx.tx_ref),
        ).toBeUndefined();
      } finally {
        delete process.env.PLATFORM_ADMIN_USER_IDS;
      }
    });

    it('staff retry a problem, or close it with a note', async () => {
      const admin = await makeCustomer(t.sequelize);
      process.env.PLATFORM_ADMIN_USER_IDS = String(admin.user.id);
      const adminToken = await login(t.app, admin.user.email);
      try {
        // Underpaid: needs a person
        const shop = await makeProduct(t.sequelize, { price: 6000 });
        await checkout(shop);
        const tx = t.flutterwave.pay('successful', { amount: 100 });
        await payments.handleWebhook(tx.id);
        const list = await as(adminToken)(
          http().get('/api/v1/admin/payments/problems'),
        );
        const problem = list.body.data.find((p: any) => p.tx_ref === tx.tx_ref);
        expect(problem.kind).toBe('amount_mismatch');

        const retry = await as(adminToken)(
          http().post(`/api/v1/admin/payments/problems/${problem.id}/retry`),
        );
        expect(retry.status).toBe(200);
        expect(retry.body.data).toMatchObject({
          outcome: 'amount_mismatch',
          solved: false,
        });

        expect(
          (
            await as(adminToken)(
              http().post(
                `/api/v1/admin/payments/problems/${problem.id}/resolve`,
              ),
            ).send({ note: '' })
          ).status,
        ).toBe(400);
        const resolved = await as(adminToken)(
          http().post(`/api/v1/admin/payments/problems/${problem.id}/resolve`),
        ).send({
          note: 'Refunded ₦100 on Flutterwave',
        });
        expect(resolved.status).toBe(200);
        const open = await as(adminToken)(
          http().get('/api/v1/admin/payments/problems'),
        );
        expect(
          open.body.data.find((p: any) => p.id === problem.id),
        ).toBeUndefined();
        const closed = await as(adminToken)(
          http().get('/api/v1/admin/payments/problems?status=resolved'),
        );
        expect(
          closed.body.data.find((p: any) => p.id === problem.id),
        ).toMatchObject({
          resolution_note: 'Refunded ₦100 on Flutterwave',
        });
        expect(
          await m().AuditLogModel.count({
            where: { action: 'payment.resolve', entity_id: problem.id },
          }),
        ).toBe(1);
      } finally {
        delete process.env.PLATFORM_ADMIN_USER_IDS;
      }
    });
  });
});
