/**
 * P0-4 / P0-6: the database production gets (every migration, run in order on
 * an empty database, no seeders) works, and stays in step with the models.
 *
 * Every integration suite already runs on that migrated schema (see
 * global-setup.js). This file checks the migrations themselves.
 */
import { readdirSync } from 'fs';
import { join } from 'path';
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCategory, makeProduct } from './fixtures';

const MIGRATIONS = join(__dirname, '../../src/infrastructure/database/migrations');
const catalogue = require('src/infrastructure/database/system-roles.js');

describe('migrations build a working database', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;
  const select = (sql: string, replacements = {}) =>
    t.sequelize.query(sql, { replacements, type: 'SELECT' }) as Promise<any[]>;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  it('ran every migration file', async () => {
    const files = readdirSync(MIGRATIONS).filter((f) => /\.(js|ts)$/.test(f)).sort();
    const ran = (await select('SELECT name FROM "SequelizeMeta" ORDER BY name')).map((r) => r.name);
    expect(ran).toEqual(files);
  });

  describe('roles and permissions without seeders (P0-4)', () => {
    it('has the owner role and every permission the API checks', async () => {
      const [owner] = await select('SELECT name FROM roles WHERE id = :id', { id: catalogue.OWNER_ROLE_ID });
      expect(owner?.name).toBe('vendor_owner');
      const names = (await select('SELECT name FROM permissions')).map((r) => r.name).sort();
      expect(names).toEqual(catalogue.PERMISSIONS.map((p: any) => p.name).sort());
    });

    it('a brand-new user creates a business and becomes its owner', async () => {
      const reg = await http()
        .post('/api/auth/register')
        .send({ name: 'Fresh Vendor', email: 'fresh@example.test', password: 'a-long-password' });
      expect(reg.status).toBe(201);
      const res = await http()
        .post('/api/v1/vendors')
        .set('Authorization', `Bearer ${reg.body.data.access_token}`)
        .send({ business_name: 'Fresh Goods', slug: 'fresh-goods', business_phone: '+2348030000000', category_id: (await makeCategory(t.sequelize)).id });
      expect(res.status).toBe(201);
      const [membership] = await select(
        'SELECT r.name FROM user_vendor_roles uvr JOIN roles r ON r.id = uvr.role_id WHERE uvr.vendor_id = :v',
        { v: res.body.data.id },
      );
      expect(membership.name).toBe('vendor_owner');
    });

    it('provisioning is idempotent and keeps existing rows', async () => {
      const { provisionSystemRoles } = catalogue;
      await t.sequelize.query("UPDATE roles SET description = 'Edited by the platform' WHERE id = 11");
      const before = (await select('SELECT COUNT(*)::int AS n FROM roles'))[0].n;
      await provisionSystemRoles(t.sequelize.getQueryInterface(), { log: () => undefined });
      await provisionSystemRoles(t.sequelize.getQueryInterface(), { log: () => undefined });
      expect((await select('SELECT COUNT(*)::int AS n FROM roles'))[0].n).toBe(before);
      expect((await select('SELECT description FROM roles WHERE id = 11'))[0].description).toBe('Edited by the platform');
    });

    it('refuses to go on when role 10 is some other role', async () => {
      const { provisionSystemRoles } = catalogue;
      await t.sequelize.query("UPDATE roles SET name = 'oweer' WHERE id = 10");
      try {
        await expect(
          provisionSystemRoles(t.sequelize.getQueryInterface(), { log: () => undefined }),
        ).rejects.toThrow(/Role 10 is named "oweer"/);
      } finally {
        await t.sequelize.query("UPDATE roles SET name = 'vendor_owner' WHERE id = 10");
      }
    });

    it('demo seeders create nothing unless asked, and never in production', async () => {
      const users = require('src/infrastructure/database/seeders/20260301000000-user-customer-data.js');
      const count = async () => (await select('SELECT COUNT(*)::int AS n FROM users'))[0].n;
      const before = await count();
      const saved = { NODE_ENV: process.env.NODE_ENV, ALLOW_DEMO_SEED: process.env.ALLOW_DEMO_SEED };
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        delete process.env.ALLOW_DEMO_SEED;
        await users.up(t.sequelize.getQueryInterface(), require('sequelize'));
        process.env.NODE_ENV = 'production';
        process.env.ALLOW_DEMO_SEED = 'true';
        await users.up(t.sequelize.getQueryInterface(), require('sequelize'));
      } finally {
        process.env.NODE_ENV = saved.NODE_ENV;
        if (saved.ALLOW_DEMO_SEED === undefined) delete process.env.ALLOW_DEMO_SEED;
        else process.env.ALLOW_DEMO_SEED = saved.ALLOW_DEMO_SEED;
        log.mockRestore();
      }
      expect(await count()).toBe(before);
      expect((await select("SELECT COUNT(*)::int AS n FROM users WHERE email = 'superadmin@ojalanta.com'"))[0].n).toBe(0);
    });
  });

  describe('schema the code relies on (P0-6)', () => {
    it('works out stock status the way the code does, reservations included', async () => {
      const shop = await makeProduct(t.sequelize, { stock: 10 });
      const status = async (changes: Record<string, unknown>) => {
        await t.sequelize.query(
          `UPDATE inventories SET ${Object.keys(changes).map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`,
          { replacements: { ...changes, id: shop.inventory.id } },
        );
        const [row] = await select('SELECT stock_status FROM inventories WHERE id = :id', { id: shop.inventory.id });
        return row.stock_status;
      };
      expect(await status({ stock_quantity: 10, reserved_quantity: 0, low_stock_threshold: 5 })).toBe('in_stock');
      expect(await status({ reserved_quantity: 7 })).toBe('low_stock');
      // All 10 held in carts: nothing left to sell.
      expect(await status({ reserved_quantity: 10 })).toBe('out_of_stock');
      expect(await status({ allow_backorders: true })).toBe('on_backorder');
      expect(await status({ track_quantity: false })).toBe('in_stock');

      // And the model agrees with the database.
      const inv = await m().InventoryModel.findByPk(shop.inventory.id);
      await inv.update({ track_quantity: true, allow_backorders: false, stock_quantity: 3, reserved_quantity: 0 });
      await inv.reload();
      expect(inv.stock_status).toBe('low_stock');
    });

    it('accepts every stock status the code knows', async () => {
      const { StockStatusEnum } = await import('src/shared');
      const [{ labels }] = await select(
        `SELECT array_agg(e.enumlabel::text) AS labels FROM pg_enum e
         JOIN pg_type ty ON ty.oid = e.enumtypid
         WHERE ty.typname = (SELECT udt_name FROM information_schema.columns
                             WHERE table_name = 'inventories' AND column_name = 'stock_status')`,
      );
      expect(labels).toEqual(expect.arrayContaining(Object.values(StockStatusEnum)));
    });

    it('lets two shops use the same SKU, but not twice in one store', async () => {
      const a = await makeProduct(t.sequelize);
      const b = await makeProduct(t.sequelize);
      const create = async (shop: typeof a, sku: string) =>
        http()
          .post(`/api/v1/vendors/${shop.vendor.id}/products`)
          .set('Authorization', `Bearer ${await login(t.app, shop.owner.email)}`)
          .send({
            name: `Tee ${Math.random()}`,
            slug: `tee-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
            status: 'draft',
            store_id: shop.store.id,
            base_price: 5000,
            variants: [{ variant_name: 'Red', sku, price: 5000, inventory: { stock_quantity: 1 } }],
          });
      expect((await create(a, 'TSHIRT-RED')).status).toBe(201);
      expect((await create(b, 'TSHIRT-RED')).status).toBe(201);
      const dup = await create(a, 'TSHIRT-RED');
      expect(dup.status).toBe(409);
    });

    it('section slugs are unique per store, not platform-wide', async () => {
      const a = await makeProduct(t.sequelize);
      const b = await makeProduct(t.sequelize);
      const post = async (shop: typeof a) =>
        http()
          .post(`/api/v1/vendors/${shop.vendor.id}/stores/${shop.store.id}/sections`)
          .set('Authorization', `Bearer ${await login(t.app, shop.owner.email)}`)
          .send({ name: 'Sale', slug: 'sale' });
      expect((await post(a)).status).toBe(201);
      expect((await post(b)).status).toBe(201);
      expect((await post(a)).status).toBe(409);
    });

    it('leaves one stock-status function (the old 4-argument rules are gone)', async () => {
      const rows = await select("SELECT pronargs FROM pg_proc WHERE proname = 'calculate_stock_status'");
      expect(rows.map((r) => r.pronargs)).toEqual([5]);
    });

    it('keeps SKUs unique for variants with no store', async () => {
      // A fresh database forbids store-less variants; older ones may have
      // them (store_id left nullable), and a partial index keeps those unique.
      const [col] = await select(
        "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'product_variants' AND column_name = 'store_id'",
      );
      expect(col.is_nullable).toBe('NO');
      const [idx] = await select("SELECT indexdef FROM pg_indexes WHERE indexname = 'variants_storeless_sku_unique'");
      expect(idx.indexdef).toMatch(/UNIQUE INDEX .* \(sku\) WHERE \(store_id IS NULL\)/);
    });

    it('rerunning the drift migration leaves correct rows untouched', async () => {
      const shop = await makeProduct(t.sequelize, { stock: 10 });
      await t.sequelize.query("UPDATE inventories SET updated_at = '2026-01-01' WHERE id = :id", { replacements: { id: shop.inventory.id } }).catch(() => undefined);
      const before = (await select('SELECT updated_at FROM inventories WHERE id = :id', { id: shop.inventory.id }))[0].updated_at;
      const migration = require('src/infrastructure/database/migrations/20261229000003-schema-drift-fixes.js');
      await migration.up(t.sequelize.getQueryInterface());
      const after = (await select('SELECT updated_at FROM inventories WHERE id = :id', { id: shop.inventory.id }))[0].updated_at;
      expect(new Date(after).getTime()).toBe(new Date(before).getTime());
      expect((await select("SELECT COUNT(*)::int AS n FROM pg_indexes WHERE indexname = 'variants_storeless_sku_unique'"))[0].n).toBe(1);
    });

    it('lets a role be created without a description', async () => {
      const role = await m().RoleModel.create({ id: 5000, name: 'no_description' });
      expect(role.id).toBe(5000);
    });
  });
});
