import { OWNER_ROLE_ID } from 'src/modules/user/permission/permissions.guard';
import { Sequelize } from 'sequelize-typescript';
import * as bcrypt from 'bcryptjs';
import * as request from 'supertest';
import { INestApplication } from '@nestjs/common';

export const PASSWORD = 'Correct-Horse-9';

let n = 0;
const uniq = () => `${Date.now().toString(36)}${n++}`;

/** A customer with a user (email) and a shipping address. */
export async function makeCustomer(sequelize: Sequelize) {
  const m = sequelize.models as any;
  const u = uniq();
  const country = await m.CountryModel.create({ name: `Nigeria ${u}`, code: `N${n}` });
  const state = await m.StateModel.create({ name: 'Lagos', country_id: country.id });
  const city = await m.CityModel.create({ name: 'Ikeja', state_id: state.id });
  const user = await m.UserModel.create({
    username: `buyer_${u}`,
    email: `buyer_${u}@example.test`,
    password_hash: bcrypt.hashSync(PASSWORD, 4),
    gender: 'female',
  });
  const customer = await m.CustomerModel.create({ user_id: user.id });
  const address = await m.AddressModel.create({
    addressable_id: customer.id,
    addressable_type: 'customer',
    address_type: 'shipping',
    type: 'home',
    contact_name: 'Ada Buyer',
    contact_phone: '+2348000000000',
    address_line1: '1 Allen Avenue',
    city_id: city.id,
    state_id: state.id,
    country_id: country.id,
  }, { validate: false });
  await customer.update({ default_address_id: address.id });
  return { user, customer, address };
}

/** A published physical product with one variant and stock. */
export async function makeProduct(
  sequelize: Sequelize,
  opts: { price?: number; stock?: number; weight?: number } = {},
) {
  const m = sequelize.models as any;
  const u = uniq();
  const owner = await m.UserModel.create({
    username: `seller_${u}`,
    email: `seller_${u}@example.test`,
    password_hash: bcrypt.hashSync(PASSWORD, 4),
    gender: 'male',
  });
  const vendor = await m.VendorModel.create({
    user_id: owner.id,
    business_name: `Shop ${u}`,
    slug: `shop-${u}`,
    business_phone: '+2348000000001',
    status: 'active',
  }, { validate: false });
  const store = await m.StoreModel.create(
    // Open for business (the model's default is 'inactive', which doesn't sell)
    { vendor_id: vendor.id, name: `Store ${u}`, slug: `store-${u}`, status: 'active' },
    { validate: false },
  );
  const product = await m.ProductModel.create({
    name: `Thing ${u}`,
    slug: `thing-${u}`,
    store_id: store.id,
    vendor_id: vendor.id,
    status: 'published',
    product_type: 'simple',
    is_active: true,
  }, { validate: false });
  const variant = await m.ProductVariantModel.create({
    product_id: product.id,
    vendor_id: vendor.id,
    store_id: store.id,
    sku: `SKU-${u}`,
    price: opts.price ?? 10000,
    weight: opts.weight ?? 1,
  }, { validate: false });
  const inventory = await m.InventoryModel.create({
    variant_id: variant.id,
    store_id: store.id,
    stock_quantity: opts.stock ?? 5,
    reserved_quantity: 0,
  }, { validate: false });
  const ownerRole = await ensureOwnerRole(sequelize);
  await m.UserVendorRoleModel.create({ user_id: owner.id, vendor_id: vendor.id, role_id: ownerRole.id });
  return { owner, vendor, store, product, variant, inventory };
}

/** The owner role as the role seeder creates it. */
export async function ensureOwnerRole(sequelize: Sequelize) {
  const m = sequelize.models as any;
  const [role] = await m.RoleModel.findOrCreate({
    where: { id: OWNER_ROLE_ID },
    defaults: { id: OWNER_ROLE_ID, name: 'vendor_owner', description: 'Vendor Owner' },
  });
  return role;
}

/** Log in over HTTP like the apps do; returns the bearer token. */
export async function login(app: INestApplication, email: string): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/auth/login')
    .send({ email, password: PASSWORD });
  const token = res.body?.data?.access_token ?? res.body?.access_token;
  if (!token) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return token;
}

/**
 * A paid order: a new customer buys `quantity` of a new product (or the
 * given shop's) and pays through the fake Flutterwave.
 */
export async function paidOrder(
  t: { app: INestApplication; sequelize: Sequelize; flutterwave: any },
  opts: { price?: number; quantity?: number; shop?: Awaited<ReturnType<typeof makeProduct>> } = {},
) {
  const { CartService } = await import('src/modules/storefront/cart/cart.service');
  const { OrderService } = await import('src/modules/vendor/orders/order.service');
  const { CheckoutPaymentService } = await import('src/modules/vendor/orders/payments/checkout-payment.service');
  const shop = opts.shop ?? (await makeProduct(t.sequelize, { price: opts.price ?? 10000, stock: 100 }));
  const buyer = await makeCustomer(t.sequelize);
  await t.app.get(CartService).addToCart(buyer.customer.id, {
    product_id: shop.product.id, product_variant_id: shop.variant.id, store_id: shop.store.id, quantity: opts.quantity ?? 1,
  } as any);
  const orders = t.app.get(OrderService);
  const { orders: created } = await orders.createCheckoutFromCart(buyer.customer.id, buyer.address.id, require('crypto').randomUUID());
  const tx = t.flutterwave.pay('successful');
  await t.app.get(CheckoutPaymentService).handleWebhook(tx.id);
  const order = await (t.sequelize.models as any).OrderModel.findByPk(created[0].id);
  return { shop, buyer, order, tx, orders };
}

/** Take a paid order through processing, shipping and delivery (the customer confirms). */
export async function deliver(orders: any, orderId: number) {
  await orders.fulfillOrder(orderId);
  await orders.shipOrder(orderId, 'TRK-1', 'GIG');
  return orders.deliverOrder(orderId, { by: 'customer', actorId: null });
}

/** A staff member of a vendor (non-owner role) holding the given permissions. */
export async function makeMember(sequelize: Sequelize, vendorId: number, permissions: string[]) {
  const m = sequelize.models as any;
  const u = uniq();
  const user = await m.UserModel.create({
    username: `staff_${u}`,
    email: `staff_${u}@example.test`,
    password_hash: bcrypt.hashSync(PASSWORD, 4),
    gender: 'female',
  });
  // One role per member: the schema allows one member per (vendor, role).
  // Ids from 1000 up, clear of the seeded roles (owner is 10).
  const nextId = Number((await m.RoleModel.max('id')) ?? 0) + 1;
  const role = await m.RoleModel.create({ id: Math.max(nextId, 1000), name: `staff_${u}` });
  const membership = await m.UserVendorRoleModel.create({ user_id: user.id, vendor_id: vendorId, role_id: role.id });
  for (const name of permissions) {
    const [p] = await m.PermissionModel.findOrCreate({ where: { name }, defaults: { name } });
    await m.UserVendorRolePermissionModel.create({ user_vendor_role_id: membership.id, permission_id: p.id });
  }
  return user;
}

/**
 * A published service (variant with duration and capacity) at a store open
 * every day 09:00-17:00.
 */
export async function makeService(
  sequelize: Sequelize,
  opts: { price?: number; duration?: number; capacity?: number } = {},
) {
  const shop = await makeProduct(sequelize, { price: opts.price ?? 5000 });
  const m = sequelize.models as any;
  await shop.product.update({ product_type: 'service' });
  await shop.variant.update({ service_duration_minutes: opts.duration ?? 60, service_capacity: opts.capacity ?? 1 });
  await m.StoreHoursModel.bulkCreate(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ store_id: shop.store.id, weekday, opens_at: '09:00', closes_at: '17:00' })),
  );
  return shop;
}

/** A local (Lagos) date `days` from today, YYYY-MM-DD. */
export function lagosDate(days: number): string {
  return new Date(Date.now() + 3600_000 + days * 86_400_000).toISOString().slice(0, 10);
}

/** A shown (active) category a business can pick at onboarding. */
export async function makeCategory(sequelize: Sequelize) {
  const u = uniq();
  return (sequelize.models as any).CategoryModel.create({ name: `Category ${u}`, slug: `category-${u}` });
}
