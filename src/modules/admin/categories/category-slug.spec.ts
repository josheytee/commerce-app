import { slugify } from './category-slug';

describe('category slugs', () => {
  it.each([
    ['Fashion & Apparel', 'fashion-apparel'],
    ["Men's Clothing", 'mens-clothing'],
    ['Women\u2019s Wear', 'womens-wear'],
    ['  Café  Crème ', 'cafe-creme'],
    ['Smartphones & Tablets', 'smartphones-tablets'],
    ['!!!', ''],
  ])('%s -> %s', (name, slug) => expect(slugify(name)).toBe(slug));

  it('stays short enough to add -2, -3 ...', () => {
    const s = slugify('a'.repeat(200));
    expect(s.length).toBeLessThanOrEqual(90);
  });
});
