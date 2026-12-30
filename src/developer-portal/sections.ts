/**
 * How the API reference is grouped (OpenAPI x-tagGroups) and what each tag
 * is about. Tags are the controllers' own @ApiTags, tidied for display.
 */

/** Consistent tag names: "Vendor · Orders" and "StoreFront - Products" become "Vendor - Orders", "Storefront - Products". */
export function displayTag(tag: string): string {
  return tag.replace(/\s+·\s+/g, ' - ').replace(/^StoreFront\b/, 'Storefront');
}

/** Controllers without @ApiTags, by path prefix. */
export const UNTAGGED_BY_PATH: Array<[RegExp, string]> = [
  [/^\/api\/v\d+\/attributes\b/, 'Attributes'],
  [/^\/api\/v\d+\/roles\b/, 'Admin - Roles'],
  [/^\/api\/v\d+\/media\b/, 'Admin - Media'],
];

export interface Section {
  id: string;
  title: string;
  tags: string[];
}

/** The reference's sections, in order. A tag not listed lands in "More". */
export const SECTIONS: Section[] = [
  {
    id: 'authentication',
    title: 'Authentication and users',
    tags: ['User Authentication', 'Users', 'Health'],
  },
  {
    id: 'products',
    title: 'Products and variants',
    tags: [
      'Storefront - Products',
      'Vendor - Products',
      'Vendor - Products Media',
      'Vendor - Digital files',
      'Vendor - Inventory',
      'Attributes',
    ],
  },
  {
    id: 'vendors',
    title: 'Vendors and stores',
    tags: [
      'Vendor Management',
      'Vendor - Onboarding',
      'Vendor - Stores',
      'Store Address',
      'Vendor - Verification documents',
      'Vendor - Custom domains',
      'Vendor - Storefront design',
      'Storefront - Design',
      'Storefront - Hosts',
      'Storefront - Links',
      'Vendor - API clients',
    ],
  },
  {
    id: 'bookings',
    title: 'Services and bookings',
    tags: ['Storefront - Bookings', 'Vendor - Bookings'],
  },
  {
    id: 'categories',
    title: 'Categories and collections',
    tags: [
      'Storefront - Categories',
      'Storefront - Sections',
      'Vendor - Store Sections',
    ],
  },
  {
    id: 'customers',
    title: 'Customers',
    tags: [
      'Customers',
      'Customer Addresses',
      'Addresses',
      'Storefront - Wishlist',
    ],
  },
  {
    id: 'orders',
    title: 'Carts and orders',
    tags: ['Storefront - Cart', 'Customer - Orders', 'Vendor - Orders'],
  },
  { id: 'payments', title: 'Payments and refunds', tags: ['Payments'] },
  {
    id: 'delivery',
    title: 'Delivery and fulfilment',
    tags: ['Vendor - Riders and dispatch', 'Rider'],
  },
  {
    id: 'balances',
    title: 'Balances and settlements',
    tags: ['Vendor - Earnings and payouts'],
  },
  {
    id: 'reviews',
    title: 'Reviews and ratings',
    tags: [
      'Storefront - Reviews',
      'Customer - Reviews',
      'Vendor - Reviews',
      'Storefront - Reports',
    ],
  },
];

/** x-tagGroups for the tags a document really has (empty groups dropped; leftovers in "More"). */
export function tagGroups(
  tags: string[],
): Array<{ name: string; tags: string[] }> {
  const present = new Set(tags);
  const used = new Set<string>();
  const groups = SECTIONS.map((s) => {
    const list = s.tags.filter((t) => present.has(t));
    list.forEach((t) => used.add(t));
    return { name: s.title, tags: list };
  }).filter((g) => g.tags.length);
  const rest = tags.filter((t) => !used.has(t)).sort();
  if (rest.length) groups.push({ name: 'More', tags: rest });
  return groups;
}
