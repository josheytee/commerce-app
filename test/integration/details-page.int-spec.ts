import * as request from 'supertest';
import { randomUUID } from 'crypto';
import { CheckoutPaymentService } from 'src/modules/vendor/orders/payments/checkout-payment.service';
import { startTestApp, TestApp } from './app';
import { lagosDate, login, makeCustomer, makeProduct, makeService } from './fixtures';

describe('details page: product and service data, booking notes, bookings-only checkout', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  async function shopper() {
    const c = await makeCustomer(t.sequelize);
    const token = await login(t.app, c.user.email);
    const as = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return { ...c, token, as };
  }

  /** A store address in Ikeja, Lagos (the street must never reach the storefront). */
  async function placeStore(store: any) {
    const country = await m().CountryModel.create({ name: `Nigeria ${store.id}`, code: `S${store.id}` });
    const state = await m().StateModel.create({ name: 'Lagos', country_id: country.id });
    const city = await m().CityModel.create({ name: 'Ikeja', state_id: state.id });
    const address = await m().AddressModel.create(
      {
        addressable_id: store.id, addressable_type: 'store', address_type: 'physical',
        contact_name: 'Front desk', contact_phone: '+2348000000009', address_line1: '7 Secret Close',
        city_id: city.id, state_id: state.id, country_id: country.id,
      },
      { validate: false },
    );
    await store.update({ address_id: address.id });
  }

  it('product details: photos in order, sellable options only, the vendor and where the store is', async () => {
    const shop = await makeProduct(t.sequelize);
    const category = await m().CategoryModel.create({ name: `Footwear ${shop.vendor.id}`, slug: `footwear-${shop.vendor.id}` }, { validate: false });
    await shop.vendor.update({ is_verified: true, category_id: category.id });
    await placeStore(shop.store);
    await m().MediaModel.create(
      { url: 'https://cdn.test/logo.png', type: 'vendor_logo', entity_type: 'vendor', entity_id: shop.vendor.id, is_primary: true },
      { validate: false },
    );
    for (const [url, type, is_primary, sort_order] of [
      ['https://cdn.test/b.jpg', 'product_gallery', false, 2],
      ['https://cdn.test/a.jpg', 'product_image', true, 5],
      ['https://cdn.test/c.jpg', 'product_gallery', false, 1],
    ] as const) {
      await m().MediaModel.create({ url, type, entity_type: 'product', entity_id: shop.product.id, is_primary, sort_order }, { validate: false });
    }

    const variant = async (status: string) =>
      m().ProductVariantModel.create(
        { product_id: shop.product.id, vendor_id: shop.vendor.id, store_id: shop.store.id, sku: `${status}-${shop.variant.id}`, price: 9000, status },
        { validate: false },
      );
    await variant('inactive');
    const soldOut = await variant('out_of_stock');
    await variant('discontinued');

    // Colour (sort 1) is listed before Size (sort 2), whatever order they were added in
    const attr = (name: string, sort_order: number) =>
      m().AttributeModel.create({ name: `${name} ${shop.variant.id}`, slug: `${name.toLowerCase()}-${shop.variant.id}`, type: 'select', sort_order }, { validate: false });
    const size = await attr('Size', 2);
    const colour = await attr('Colour', 1);
    const m1 = await m().AttributeValueModel.create({ attribute_id: size.id, value: 'M', display_value: 'M', sort_order: 1 }, { validate: false });
    const red = await m().AttributeValueModel.create({ attribute_id: colour.id, value: 'red', display_value: 'Red', sort_order: 1 }, { validate: false });
    await m().ProductVariantAttributeValueModel.create({ variant_id: shop.variant.id, attribute_id: size.id, attribute_value_id: m1.id });
    await m().ProductVariantAttributeValueModel.create({ variant_id: shop.variant.id, attribute_id: colour.id, attribute_value_id: red.id });

    for (const path of [`/api/v1/products/slug/${shop.product.slug}`, `/api/v1/products/${shop.product.id}`]) {
      const res = await http().get(path);
      expect(res.status).toBe(200);
      const p = res.body.data;
      expect(p.featured_image).toBe('https://cdn.test/a.jpg');
      expect(p.gallery_images).toEqual(['https://cdn.test/a.jpg', 'https://cdn.test/c.jpg', 'https://cdn.test/b.jpg']);
      expect(p.variants.map((v: any) => v.id)).toEqual([shop.variant.id, soldOut.id]);
      expect(p.variants[0].attribute_values.map((a: any) => a.display_value)).toEqual(['Red', 'M']);
      expect(p.vendor).toEqual({
        id: shop.vendor.id, name: shop.vendor.business_name, slug: shop.vendor.slug, logo: 'https://cdn.test/logo.png',
        category_id: category.id, verified: true,
      });
      expect(p.store).toEqual({ id: shop.store.id, name: shop.store.name, slug: shop.store.slug, verified: false, city: 'Ikeja', state: 'Lagos' });
      expect(JSON.stringify(p)).not.toContain('Secret Close');
      expect(p.variants[0]).toMatchObject({ service_duration_minutes: null, service_capacity: null });
    }

    // An explicit include still returns just what was asked for
    const lean = await http().get(`/api/v1/products/${shop.product.id}?include=variants`);
    expect(lean.status).toBe(200);
    expect(lean.body.data.vendor).toBeNull();
  });

  it('the cart refuses options the vendor switched off', async () => {
    const shop = await makeProduct(t.sequelize);
    const off = await m().ProductVariantModel.create(
      { product_id: shop.product.id, vendor_id: shop.vendor.id, store_id: shop.store.id, sku: `OFF-${shop.variant.id}`, price: 9000, status: 'inactive' },
      { validate: false },
    );
    await m().InventoryModel.create({ variant_id: off.id, store_id: shop.store.id, stock_quantity: 5, reserved_quantity: 0 }, { validate: false });
    const c = await shopper();
    const add = (variantId: number) =>
      c.as(http().post('/api/v1/cart')).send({ product_id: shop.product.id, product_variant_id: variantId, store_id: shop.store.id, quantity: 1 });

    const refused = await add(off.id);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/not available/);
    expect((await add(shop.variant.id)).status).toBe(201);
  });

  it('services: duration and capacity on the details page; store hours say how far ahead you can book', async () => {
    const shop = await makeService(t.sequelize, { duration: 45, capacity: 2 });
    const p = (await http().get(`/api/v1/products/slug/${shop.product.slug}`)).body.data;
    expect(p.product_type).toBe('service');
    expect(p.variants[0]).toMatchObject({ service_duration_minutes: 45, service_capacity: 2 });

    const hours = (await http().get(`/api/v1/stores/${shop.store.id}/hours`)).body.data;
    expect(hours.booking_window).toEqual({
      max_days_ahead: Number(process.env.BOOKING_MAX_DAYS_AHEAD || 60),
      min_notice_minutes: Number(process.env.BOOKING_MIN_NOTICE_MINUTES || 60),
      hold_minutes: Number(process.env.BOOKING_HOLD_MINUTES || 15),
    });
  });

  it('a booking note reaches the cart, the order and the vendor; a cart of bookings needs no address', async () => {
    const shop = await makeService(t.sequelize, { price: 8000 });
    const c = await shopper();
    const book = (body: any) =>
      c.as(http().post('/api/v1/cart')).send({
        product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: 1,
        booking_date: lagosDate(3), start_time: '10:00', ...body,
      });

    expect((await book({ booking_note: 'x'.repeat(501) })).status).toBe(400);
    expect((await book({ booking_note: '  Second floor, gate code 1234.  ' })).status).toBe(201);
    const booking = await m().ServiceBookingModel.findOne({ where: { customer_id: c.customer.id } });
    expect(booking.notes).toBe('Second floor, gate code 1234.');
    const cart = await c.as(http().get('/api/v1/cart'));
    expect(cart.body.data.items[0].service_booking.notes).toBe('Second floor, gate code 1234.');

    // No address: fine, nothing is delivered
    const checkout = await c.as(http().post('/api/v1/orders/checkout/from-cart')).send({ idempotency_key: randomUUID() });
    expect(checkout.status).toBe(201);
    expect(checkout.body.data.payment_url).toBeTruthy();
    const orderId = checkout.body.data.orders[0].id;
    const order = await m().OrderModel.findByPk(orderId);
    expect(order).toMatchObject({ fulfillment_mode: 'appointment', shipping_address_snapshot: null });
    expect(Number(order.shipping_amount)).toBe(0);

    await t.app.get(CheckoutPaymentService).handleWebhook(t.flutterwave.pay('successful').id);
    const detail = await c.as(http().get(`/api/v1/orders/${orderId}`));
    expect(detail.body.data.items[0].service_booking).toMatchObject({ status: 'confirmed', notes: 'Second floor, gate code 1234.' });
    // …and in the customer's order list
    const mine = await c.as(http().get('/api/v1/orders'));
    const listed = mine.body.data.orders.find((o: any) => o.id === orderId);
    expect(listed.items[0].service_booking).toMatchObject({ notes: 'Second floor, gate code 1234.' });

    const owner = await login(t.app, shop.owner.email);
    const list = await http().get(`/api/v1/vendors/${shop.vendor.id}/bookings?date=${lagosDate(3)}`).set('Authorization', `Bearer ${owner}`);
    expect(list.body.data[0]).toMatchObject({ id: booking.id, note: 'Second floor, gate code 1234.' });
  });

  it('a cart with something to deliver still needs an address', async () => {
    const goods = await makeProduct(t.sequelize);
    const c = await shopper();
    expect((await c.as(http().post('/api/v1/cart')).send({
      product_id: goods.product.id, product_variant_id: goods.variant.id, store_id: goods.store.id, quantity: 1,
    })).status).toBe(201);

    const noAddress = await c.as(http().post('/api/v1/orders/checkout/from-cart')).send({ idempotency_key: randomUUID() });
    expect(noAddress.status).toBe(400);
    expect(noAddress.body.message).toMatch(/delivery address/);
    // Nothing was created: the same cart checks out once an address is given
    const withAddress = await c.as(http().post('/api/v1/orders/checkout/from-cart'))
      .send({ idempotency_key: randomUUID(), shipping_address_id: c.address.id });
    expect(withAddress.status).toBe(201);
  });
});
