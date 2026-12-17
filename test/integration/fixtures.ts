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
  const customer = await m.CustomerModel.create(
    { user_id: user.id, default_address_id: 0 },
    { validate: false },
  );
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
    { vendor_id: vendor.id, name: `Store ${u}`, slug: `store-${u}` },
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
  await ensureOwnerRole(sequelize);
  await m.UserVendorRoleModel.create({ user_id: owner.id, vendor_id: vendor.id, role_id: 1 });
  return { owner, vendor, store, product, variant, inventory };
}

async function ensureOwnerRole(sequelize: Sequelize) {
  const m = sequelize.models as any;
  await m.RoleModel.findOrCreate({ where: { id: 1 }, defaults: { id: 1, name: 'owner' } });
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
