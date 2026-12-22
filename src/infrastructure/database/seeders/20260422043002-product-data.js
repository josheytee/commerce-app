'use strict';
const { skipDemoSeed } = require('../demo-guard');

// Catalogue: products, variants, stock and images for every store, shaped
// the way the API creates them (vendor ProductService.create):
// - a product belongs to its store's vendor;
// - simple, digital and service products have one default variant;
//   variable products have colour/size variants linked to attribute values;
// - every variant has exactly one inventories row (stock lives there);
// - prices are NGN.
// Stores that sell services get opening hours, so bookings have slots.
//
// Vendor 1 (the vendor@ojalanta.com test login) gets every product type,
// all published and in stock, in its first store.

const { faker } = require('@faker-js/faker');

const PRODUCTS_PER_STORE = { min: 4, max: 8 };
const TEST_VENDOR_ID = 1;
const TEST_STORE_TYPES = ['simple', 'simple', 'variable', 'variable', 'service', 'digital'];

const pickType = () =>
  faker.helpers.weightedArrayElement([
    { weight: 50, value: 'simple' },
    { weight: 30, value: 'variable' },
    { weight: 10, value: 'service' },
    { weight: 10, value: 'digital' },
  ]);

const pickStatus = () =>
  faker.helpers.weightedArrayElement([
    { weight: 80, value: 'published' },
    { weight: 15, value: 'draft' },
    { weight: 5, value: 'archived' },
  ]);

/** NGN price rounded to 50. */
const ngn = (min, max) => Math.round(faker.number.int({ min, max }) / 50) * 50;

const priceFor = (type) =>
  ({
    simple: () => ngn(1500, 250000),
    variable: () => ngn(3000, 120000),
    service: () => ngn(5000, 60000),
    digital: () => ngn(1000, 20000),
  })[type]();

// Same rules as InventoryService.deriveStockStatus.
const stockStatus = (stock, threshold) =>
  stock <= 0 ? 'out_of_stock' : stock <= threshold ? 'low_stock' : 'in_stock';

const SERVICE_NAMES = [
  'Haircut & Styling', 'Home Cleaning', 'Phone Screen Repair', 'Laptop Servicing',
  'Makeup Session', 'Massage Therapy', 'Car Wash', 'Tailoring Fitting', 'Photo Shoot',
];
const DIGITAL_NAMES = [
  'E-book', 'Online Course', 'Recipe Pack', 'Design Template Bundle',
  'Music Album', 'Photography Presets', 'Business Plan Template',
];

const productName = (type) => {
  if (type === 'service') return faker.helpers.arrayElement(SERVICE_NAMES);
  if (type === 'digital') return `${faker.commerce.productAdjective()} ${faker.helpers.arrayElement(DIGITAL_NAMES)}`;
  return faker.commerce.productName();
};

module.exports = {
  async up(queryInterface) {
    if (skipDemoSeed('products')) return;
    const select = (sql) =>
      queryInterface.sequelize.query(sql, { type: queryInterface.sequelize.QueryTypes.SELECT });

    const stores = await select(`SELECT id, vendor_id FROM stores WHERE deleted_at IS NULL ORDER BY id`);
    const sections = await select(`SELECT id FROM sections WHERE deleted_at IS NULL ORDER BY id`);
    if (!stores.length || !sections.length) {
      throw new Error('Run the store and section seeders first');
    }

    // Colour and size values from the attribute seeders.
    const values = await select(`
      SELECT a.slug AS attribute, a.id AS attribute_id, v.id, v.value
        FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
       WHERE a.slug IN ('color', 'size') ORDER BY v.sort_order`);
    const colors = values.filter((v) => v.attribute === 'color');
    const sizes = values.filter((v) => v.attribute === 'size');

    const testStore = stores.find((s) => s.vendor_id === TEST_VENDOR_ID);

    // ---- Products ----
    const plans = [];
    for (const store of stores) {
      const isTestStore = store === testStore;
      const types = isTestStore
        ? TEST_STORE_TYPES
        : Array.from({ length: faker.number.int(PRODUCTS_PER_STORE) }, pickType);
      for (const type of types) {
        plans.push({ store, type, status: isTestStore ? 'published' : pickStatus(), isTestStore });
      }
    }

    const now = new Date();
    const products = plans.map((p, i) => {
      const name = productName(p.type);
      const basePrice = priceFor(p.type);
      const published = p.status === 'published';
      return {
        store_id: p.store.id,
        vendor_id: p.store.vendor_id,
        section_id: faker.helpers.arrayElement(sections).id,
        name,
        slug: `${faker.helpers.slugify(name).toLowerCase()}-${i + 1}`,
        description: faker.commerce.productDescription(),
        short_description: faker.lorem.sentence(10),
        specification: JSON.stringify({
          material: faker.commerce.productMaterial(),
          warranty: `${faker.number.int({ min: 1, max: 3 })} years`,
        }),
        base_price: basePrice,
        compare_at_price: faker.datatype.boolean({ probability: 0.3 })
          ? Math.round((basePrice * 1.2) / 50) * 50
          : null,
        cost_price: Math.round(basePrice * 0.6),
        sales_count: faker.number.int({ min: 0, max: 500 }),
        total_ratings: 0,
        views: faker.number.int({ min: 0, max: 5000 }),
        meta_title: name,
        meta_description: faker.lorem.sentence(15),
        meta_keywords: faker.commerce.productAdjective(),
        published_at: published ? faker.date.past({ years: 1 }) : null,
        is_featured: faker.datatype.boolean({ probability: 0.15 }),
        is_active: published,
        review_able: true,
        is_taxable: false,
        status: p.status,
        product_type: p.type,
        created_at: faker.date.past({ years: 1 }),
        updated_at: now,
      };
    });

    const insertedProducts = await queryInterface.bulkInsert('products', products, {
      returning: ['id'],
    });
    insertedProducts.forEach((row, i) => (plans[i].id = row.id));
    console.log(`✅ Inserted ${insertedProducts.length} products`);

    // ---- Variants ----
    const variants = [];
    const variantLinks = []; // per variant: attribute value rows to link
    for (const [i, plan] of plans.entries()) {
      const product = products[i];
      const base = {
        product_id: plan.id,
        store_id: product.store_id,
        vendor_id: product.vendor_id,
        status: 'active',
        created_at: product.created_at,
        updated_at: now,
      };
      const sku = (n) => `S${product.store_id}-P${plan.id}-${n}`;

      if (plan.type !== 'variable') {
        const isService = plan.type === 'service';
        variants.push({
          ...base,
          sku: sku('DEFAULT'),
          variant_name: 'Default',
          price: product.base_price,
          compare_at_price: product.compare_at_price,
          cost_price: product.cost_price,
          is_default: true,
          position: 0,
          weight: plan.type === 'simple' ? faker.number.float({ min: 0.2, max: 15, fractionDigits: 2 }) : null,
          requires_shipping: plan.type === 'simple',
          service_duration_minutes: isService ? faker.helpers.arrayElement([30, 60, 90]) : null,
          service_capacity: isService ? faker.number.int({ min: 1, max: 3 }) : null,
          attributes: JSON.stringify({}),
        });
        variantLinks.push([]);
        continue;
      }

      const combos = faker.helpers
        .arrayElements(colors, { min: 1, max: 3 })
        .flatMap((color) =>
          faker.helpers.arrayElements(sizes, { min: 1, max: 3 }).map((size) => [color, size]),
        )
        .slice(0, 6);
      combos.forEach(([color, size], n) => {
        const price = Math.round((product.base_price * faker.number.float({ min: 0.9, max: 1.2 })) / 50) * 50;
        variants.push({
          ...base,
          sku: sku(`${color.value}-${size.value}`.toUpperCase().replace(/\s+/g, '')),
          variant_name: `${color.value} / ${size.value}`,
          price,
          compare_at_price: null,
          cost_price: Math.round(price * 0.6),
          is_default: n === 0,
          position: n,
          weight: faker.number.float({ min: 0.2, max: 5, fractionDigits: 2 }),
          requires_shipping: true,
          service_duration_minutes: null,
          service_capacity: null,
          attributes: JSON.stringify({ color: color.value, size: size.value }),
        });
        variantLinks.push([color, size]);
      });
    }

    const insertedVariants = await queryInterface.bulkInsert('product_variants', variants, {
      returning: ['id'],
    });
    console.log(`✅ Inserted ${insertedVariants.length} product variants`);

    const links = insertedVariants.flatMap((row, i) =>
      variantLinks[i].map((v) => ({
        variant_id: row.id,
        attribute_id: v.attribute_id,
        attribute_value_id: v.id,
      })),
    );
    if (links.length) {
      await queryInterface.bulkInsert('product_variant_attribute_values', links);
    }

    // ---- Stock: one inventories row per variant ----
    const testStoreIds = new Set(plans.filter((p) => p.isTestStore).map((p) => p.id));
    const inventories = insertedVariants.map((row, i) => {
      const v = variants[i];
      const inTestStore = testStoreIds.has(v.product_id);
      const stock = inTestStore
        ? 50
        : faker.datatype.boolean({ probability: 0.1 })
          ? 0
          : faker.number.int({ min: 1, max: 100 });
      return {
        variant_id: row.id,
        store_id: v.store_id,
        stock_quantity: stock,
        reserved_quantity: 0,
        track_quantity: true,
        allow_backorders: false,
        low_stock_threshold: 5,
        stock_status: stockStatus(stock, 5),
        created_at: now,
        updated_at: now,
      };
    });
    await queryInterface.bulkInsert('inventories', inventories);
    console.log(`✅ Inserted ${inventories.length} inventory rows`);

    // ---- Denormalised product fields ----
    await queryInterface.sequelize.query(`
      UPDATE products p SET
        min_variant_price = s.min_price,
        max_variant_price = s.max_price,
        total_stock_quantity = s.stock,
        in_stock = s.stock > 0
      FROM (
        SELECT v.product_id, MIN(v.price) AS min_price, MAX(v.price) AS max_price,
               COALESCE(SUM(i.stock_quantity), 0) AS stock
          FROM product_variants v LEFT JOIN inventories i ON i.variant_id = v.id
         GROUP BY v.product_id
      ) s
      WHERE s.product_id = p.id`);

    // ---- Images ----
    const media = plans.flatMap((plan) =>
      Array.from({ length: faker.number.int({ min: 1, max: 4 }) }, (_, j) => {
        const seed = faker.string.alphanumeric(12);
        return {
          url: `https://picsum.photos/seed/${seed}/800/600`,
          key: `products/${plan.id}/${seed}.jpg`,
          thumbnail_url: `https://picsum.photos/seed/${seed}/300/200`,
          medium_url: `https://picsum.photos/seed/${seed}/400/300`,
          alt_text: products[plans.indexOf(plan)].name,
          type: 'product_image',
          entity_type: 'product',
          entity_id: plan.id,
          sort_order: j,
          is_primary: j === 0,
          mime_type: 'image/jpeg',
          created_at: now,
          updated_at: now,
        };
      }),
    );
    await queryInterface.bulkInsert('media', media);
    console.log(`✅ Inserted ${media.length} product images`);

    // ---- Opening hours for stores that sell services: Mon–Sat 09:00–18:00 ----
    const serviceStores = [...new Set(plans.filter((p) => p.type === 'service').map((p) => p.store.id))];
    const hours = serviceStores.flatMap((storeId) =>
      [1, 2, 3, 4, 5, 6].map((weekday) => ({
        store_id: storeId,
        weekday,
        opens_at: '09:00',
        closes_at: '18:00',
        created_at: now,
        updated_at: now,
      })),
    );
    if (hours.length) {
      await queryInterface.bulkInsert('store_hours', hours);
      console.log(`✅ Opening hours for ${serviceStores.length} stores with services`);
    }
  },

  async down(queryInterface) {
    await queryInterface.bulkDelete('store_hours', null, {});
    await queryInterface.bulkDelete('media', { entity_type: 'product' }, {});
    await queryInterface.bulkDelete('inventories', null, {});
    await queryInterface.bulkDelete('product_variant_attribute_values', null, {});
    await queryInterface.bulkDelete('product_variants', null, {});
    await queryInterface.bulkDelete('products', null, {});
  },
};
