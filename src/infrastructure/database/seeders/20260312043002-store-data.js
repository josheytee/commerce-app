'use strict';
const { skipDemoSeed } = require('../demo-guard');

const { faker } = require('@faker-js/faker');

// Store name prefixes and suffixes
const STORE_PREFIXES = [
  'Super',
  'Mega',
  'Elite',
  'Premium',
  'Royal',
  'Prime',
  'Global',
  'Quality',
  'Best',
  'Top',
  'Ultra',
  'Max',
  'Pro',
  'Smart',
  'Express',
  'Plus',
];

const STORE_SUFFIXES = [
  'Store',
  'Shop',
  'Mart',
  'Outlet',
  'Hub',
  'Center',
  'Depot',
  'Market',
  'Emporium',
  'Boutique',
  'Gallery',
  'Zone',
  'Place',
  'Corner',
  'Spot',
];

// Store name themes by vendor category
const STORE_THEMES = {
  Electronics: [
    'Tech',
    'Gadget',
    'Digital',
    'Computer',
    'Phone',
    'Device',
    'Gaming',
  ],
  Fashion: [
    'Style',
    'Trend',
    'Wear',
    'Clothing',
    'Apparel',
    'Attire',
    'Fashion',
  ],
  'Home & Living': [
    'Home',
    'Living',
    'Decor',
    'Furniture',
    'Interior',
    'Space',
  ],
  'Beauty & Personal Care': [
    'Beauty',
    'Glow',
    'Care',
    'Spa',
    'Cosmetics',
    'Skincare',
  ],
  'Food & Beverages': [
    'Food',
    'Taste',
    'Flavor',
    'Fresh',
    'Market',
    'Groceries',
  ],
  'Health & Wellness': ['Health', 'Wellness', 'Fit', 'Active', 'Vital', 'Care'],
  'Books & Stationery': ['Book', 'Read', 'Page', 'Story', 'Knowledge', 'Learn'],
  'Toys & Games': ['Toy', 'Play', 'Fun', 'Game', 'Kid', 'Joy', 'Wonder'],
  'Sports & Outdoors': [
    'Sport',
    'Fitness',
    'Active',
    'Outdoor',
    'Adventure',
    'Gear',
  ],
  Automotive: ['Auto', 'Drive', 'Car', 'Vehicle', 'Motor', 'Wheel', 'Speed'],
  'Pet Supplies': ['Pet', 'Paw', 'Animal', 'Critter', 'Furry', 'Tail'],
  'Jewelry & Watches': ['Jewel', 'Time', 'Watch', 'Diamond', 'Gold', 'Luxury'],
};

// Generate store name
const generateStoreName = (vendor, index) => {
  const vendorCategory = vendor.category_name || 'Store';
  const theme = STORE_THEMES[vendorCategory] || ['Store'];
  const prefix =
    STORE_PREFIXES[Math.floor(Math.random() * STORE_PREFIXES.length)];
  const themeWord = theme[Math.floor(Math.random() * theme.length)];
  const suffix =
    STORE_SUFFIXES[Math.floor(Math.random() * STORE_SUFFIXES.length)];

  const patterns = [
    `${prefix} ${themeWord} ${suffix}`,
    `${themeWord} ${suffix}`,
    `${vendor.business_name.split(' ')[0]} ${themeWord}`,
    `${themeWord} by ${vendor.business_name.split(' ')[0]}`,
  ];

  return patterns[Math.floor(Math.random() * patterns.length)];
};

// Generate store slug
const generateSlug = (name, vendorId, storeIndex) => {
  const baseSlug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${baseSlug}-${vendorId}-${storeIndex}`;
};

// Generate store description
const generateStoreDescription = (name, vendor) => {
  const templates = [
    `${name} is your premier destination for quality products in Nigeria. We offer authentic items at competitive prices with excellent customer service.`,
    `Welcome to ${name}, where we bring you the best selections from around the world. Shop with confidence and enjoy fast delivery nationwide.`,
    `${name} has been serving customers across Nigeria with top-quality products. We pride ourselves on authenticity and customer satisfaction.`,
    `Discover amazing deals at ${name}. We offer competitive prices, secure payment options, and reliable delivery to your doorstep.`,
    `${name} - Your trusted store in Nigeria. Quality products, best prices, and exceptional service guaranteed.`,
  ];

  return templates[Math.floor(Math.random() * templates.length)];
};

// Generate meta description
const generateMetaDescription = (name) => {
  const templates = [
    `Shop the best products at ${name}. Quality items, competitive prices, and fast delivery across Nigeria. Order now!`,
    `${name} - Your one-stop shop for premium products in Nigeria. Browse our collection and enjoy amazing discounts today.`,
    `Find authentic products at ${name}. We offer secure payment, nationwide delivery, and excellent customer support.`,
  ];

  return templates[Math.floor(Math.random() * templates.length)];
};

// Generate tags (PostgreSQL array format)
const generateTags = (vendorCategory) => {
  const baseTags = [
    vendorCategory.toLowerCase(),
    'nigeria',
    'online shopping',
    'quality products',
  ];
  const additionalTags = [
    'best prices',
    'fast delivery',
    'authentic',
    'trusted store',
    'sale',
    'discount',
  ];

  const numTags = Math.floor(Math.random() * 4) + 3;
  const allTags = [...baseTags, ...additionalTags];
  const selectedTags = allTags
    .sort(() => 0.5 - Math.random())
    .slice(0, numTags);

  // Return PostgreSQL array format
  return `{${selectedTags.join(',')}}`;
};

// Generate address for store
// `places` are seeded city rows ({ city_id, state_id, country_id }).
const generateStoreAddress = (storeId, vendorId, storeIndex, places) => {
  const place = places[Math.floor(Math.random() * places.length)];

  const streetNames = [
    'Main Road',
    'Market Street',
    'Commercial Avenue',
    'Business District',
    'Shopping Complex',
    'Plaza Road',
  ];
  const streetName =
    streetNames[Math.floor(Math.random() * streetNames.length)];
  const buildingNumber = Math.floor(Math.random() * 200) + 1;

  return {
    addressable_id: storeId,
    addressable_type: 'store',
    address_type: Math.random() > 0.3 ? 'both' : 'physical',
    label: ['Main Store', 'Warehouse', 'Head Office', 'Branch', 'Outlet'][
      Math.floor(Math.random() * 5)
    ],
    contact_name: `Store Manager - ${storeIndex}`,
    contact_phone: `+234803${faker.string.numeric(7)}`,
    address_line1: `${buildingNumber} ${streetName}`,
    address_line2:
      Math.random() > 0.5
        ? `Suite ${Math.floor(Math.random() * 100) + 1}`
        : null,
    landmark: [
      'Near City Mall',
      'Opposite Central Bank',
      'Beside Police Station',
      'Next to Hospital',
    ][Math.floor(Math.random() * 4)],
    city_id: place.city_id,
    state_id: place.state_id,
    country_id: place.country_id,
    postal_code: faker.string.numeric(6),
    po_box:
      Math.random() > 0.7
        ? `PO Box ${Math.floor(Math.random() * 10000)}`
        : null,
    is_default: false,
    is_verified: Math.random() > 0.2,
    delivery_instructions: Math.random() > 0.5 ? 'Call before delivery' : null,
    // Around Lagos.
    latitude: 6.45 + Math.random() * 0.2,
    longitude: 3.3 + Math.random() * 0.3,
    created_at: new Date(),
    updated_at: new Date(),
  };
};

// Generate addresses for stores
const generateAddresses = (stores, places) => {
  const addresses = [];
  let addressId = 1;

  for (const store of stores) {
    // Each store has 1-3 addresses
    const numAddresses = Math.floor(Math.random() * 2) + 1;

    for (let i = 0; i < numAddresses; i++) {
      const address = generateStoreAddress(store.id, store.vendor_id, i + 1, places);
      address.id = addressId++;

      // Set first address as default
      if (i === 0) {
        address.is_default = true;
      }

      addresses.push(address);
    }
  }

  return addresses;
};

// Generate stores
const generateStores = async (queryInterface, limit = 30) => {
  // Get existing vendors
  const vendors = await queryInterface.sequelize.query(
    `SELECT v.id, v.business_name, c.name as category_name 
     FROM vendors v
     LEFT JOIN categories c ON v.category_id = c.id
     WHERE v.status = 'active'
     ORDER BY v.id
     LIMIT ${limit};`,
    { type: queryInterface.sequelize.QueryTypes.SELECT },
  );

  if (vendors.length === 0) {
    console.log('⚠️ No vendors found. Please run vendor seeder first.');
    return { stores: [], addresses: [] };
  }

  const stores = [];
  const statuses = ['active', 'active', 'active', 'inactive', 'suspended'];
  let storeId = 1;

  for (const vendor of vendors) {
    // Each vendor can have 1-3 stores
    const numStores = Math.floor(Math.random() * 3) + 1;

    for (let i = 0; i < numStores; i++) {
      const storeName = generateStoreName(vendor, i);
      const slug = generateSlug(storeName, vendor.id, i);
      // The test vendor's (vendor 1) first store is always open.
      const status =
        vendor.id === 1 && i === 0
          ? 'active'
          : statuses[Math.floor(Math.random() * statuses.length)];
      const isVerified = status === 'active' && Math.random() > 0.3;
      const isFeatured = isVerified && Math.random() > 0.8;

      stores.push({
        id: storeId++,
        name: storeName,
        description: generateStoreDescription(storeName, vendor),
        vendor_id: vendor.id,
        address_id: null, // Will be updated after addresses are created
        slug: slug,
        meta_title: `${storeName} - Best ${vendor.category_name || 'Products'} Store in Nigeria`,
        meta_description: generateMetaDescription(storeName),
        tags: generateTags(vendor.category_name || 'Store'),
        status: status,
        is_verified: isVerified,
        is_featured: isFeatured,
        created_at: faker.date.past({ years: 1 }),
        updated_at: new Date(),
        deleted_at: null,
      });
    }
  }

  return { stores, vendors };
};

module.exports = {
  async up(queryInterface, Sequelize) {
    if (skipDemoSeed('stores')) return;
    // Generate stores first
    const { stores, vendors } = await generateStores(queryInterface, 30);

    if (stores.length === 0) {
      console.log('⚠️ No stores generated. Exiting seeder.');
      return;
    }

    // Insert stores
    await queryInterface.bulkInsert('stores', stores, {});
    console.log(`✅ Inserted ${stores.length} stores`);

    // Reset store sequence
    await queryInterface.sequelize.query(
      `SELECT setval('stores_id_seq', (SELECT MAX(id) FROM stores));`,
    );

    // Store addresses use seeded Nigerian cities (location seeder).
    const places = await queryInterface.sequelize.query(
      `SELECT c.id AS city_id, s.id AS state_id, s.country_id
         FROM cities c
         JOIN states s ON s.id = c.state_id
         JOIN countries co ON co.id = s.country_id
        WHERE co.name = 'Nigeria'`,
      { type: queryInterface.sequelize.QueryTypes.SELECT },
    );
    if (!places.length) throw new Error('Run the location seeder first: no Nigerian cities');

    // Generate addresses for stores
    const addresses = generateAddresses(stores, places);

    if (addresses.length > 0) {
      await queryInterface.bulkInsert('addresses', addresses, {});
      console.log(`✅ Inserted ${addresses.length} store addresses`);

      // Reset address sequence
      await queryInterface.sequelize.query(
        `SELECT setval('addresses_id_seq', (SELECT MAX(id) FROM addresses));`,
      );

      // Update stores with their primary address_id
      for (const store of stores) {
        const primaryAddress = addresses.find(
          (addr) =>
            addr.addressable_id === store.id &&
            addr.addressable_type == 'store' &&
            addr.is_default,
        );

        if (primaryAddress) {
          await queryInterface.sequelize.query(
            `UPDATE stores SET address_id = ${primaryAddress.id} WHERE id = ${store.id};`,
          );
        }
      }
      console.log(`✅ Updated stores with address references`);
    }

    // Create indexes for addresses (if not already created by migration)
    try {
      await queryInterface.addIndex(
        'addresses',
        ['addressable_id', 'addressable_type'],
        {
          name: 'idx_addresses_polymorphic',
        },
      );
    } catch (error) {
      // Index might already exist
      console.log('Note: Some indexes may already exist');
    }
  },

  async down(queryInterface, Sequelize) {
    // Delete in reverse order
    await queryInterface.bulkDelete(
      'addresses',
      { addressable_type: 'store' },
      {},
    );
    console.log('✅ Store addresses removed');

    await queryInterface.bulkDelete('stores', null, {});
    console.log('✅ Stores removed');

    // Reset sequences
    await queryInterface.sequelize.query(
      `ALTER SEQUENCE stores_id_seq RESTART WITH 1;`,
    );
    await queryInterface.sequelize.query(
      `ALTER SEQUENCE addresses_id_seq RESTART WITH 1;`,
    );
  },
};
