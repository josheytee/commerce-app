import {
  CLASSIC_BLOCKS,
  PRESETS,
  applyPreset,
  contrast,
  contrastProblems,
  defaultSettings,
  designCatalogue,
  designImages,
  normaliseDesign,
  onColor,
  readableOn,
  resolveDesign,
  socialHandle,
} from './design-schema';

const ok = (input: unknown, opts = {}) => {
  const r = normaliseDesign(input, opts);
  expect(r.problems).toEqual([]);
  return r.settings;
};
const problems = (input: unknown, opts = {}) =>
  normaliseDesign(input, opts).problems.map((p) => p.path);

describe('storefront design schema', () => {
  it('every preset is a complete, readable design system', () => {
    for (const [id, p] of Object.entries(PRESETS)) {
      expect(contrastProblems(p.tokens.colors)).toEqual([]);
      const d = resolveDesign({
        ...defaultSettings(),
        preset: id as keyof typeof PRESETS,
      });
      expect(d.typography.heading).toBeTruthy();
      expect(d.card.style).toBeTruthy();
      expect(
        contrast(d.derived.primary_ink, d.colors.background),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(d.derived.on_primary, d.colors.primary),
      ).toBeGreaterThanOrEqual(3);
      expect(d.homepage.blocks.length).toBeGreaterThan(0);
    }
    expect(Object.keys(PRESETS)).toEqual([
      'minimal',
      'editorial',
      'modern',
      'luxury',
      'boutique',
      'bold',
      'natural',
    ]);
  });

  it('a business with no design gets today’s shop page', () => {
    const d = resolveDesign(defaultSettings());
    expect(d.preset).toBe('modern');
    expect(d.homepage.blocks.map((b) => b.type)).toEqual(
      CLASSIC_BLOCKS.map((b) => b.type),
    );
  });

  it('keeps overrides on top of the preset and drops unknown keys', () => {
    const s = ok({
      preset: 'minimal',
      colors: { primary: '#ABC', css: 'body{}' },
      typography: { heading: 'fraunces' },
      script: '<script>alert(1)</script>',
    });
    expect(s.colors).toEqual({ primary: '#aabbcc' });
    expect((s as any).script).toBeUndefined();
    const d = resolveDesign(s);
    expect(d.colors.primary).toBe('#aabbcc');
    expect(d.colors.background).toBe(PRESETS.minimal.tokens.colors.background);
    expect(d.typography).toEqual({
      ...PRESETS.minimal.tokens.typography,
      heading: 'fraunces',
    });
  });

  it('refuses values outside the lists, and CSS-like colours', () => {
    expect(problems({ preset: 'neon' })).toEqual(['preset']);
    expect(problems({ colors: { primary: 'red' } })).toEqual([
      'colors.primary',
    ]);
    expect(problems({ colors: { primary: 'url(javascript:x)' } })).toEqual([
      'colors.primary',
    ]);
    expect(problems({ typography: { body: 'comic_sans' } })).toEqual([
      'typography.body',
    ]);
    expect(problems({ shape: { card_radius: 13 } })).toEqual([
      'shape.card_radius',
    ]);
    expect(
      problems({ card: { style: 'fancy', show: { rating: 'yes' } } }),
    ).toEqual(['card.style', 'card.show.rating']);
  });

  it('refuses unreadable colour combinations', () => {
    const r = normaliseDesign({
      colors: { text: '#dddddd', background: '#ffffff' },
    });
    expect(r.problems.map((p) => p.path)).toContain('colors.text');
    expect(r.problems[0].message).toMatch(/needs 4.5:1/);
  });

  it('checks homepage sections: types, layouts, text, images, buttons, ids', () => {
    const s = ok({
      homepage: {
        blocks: [
          {
            type: 'hero',
            variant: 'full',
            heading: '  Big sale  ',
            image: 'https://cdn.example/a.png',
            button: { label: 'Shop', target: 'products' },
          },
          {
            type: 'promo_banner',
            id: 'promo',
            button: { label: 'Gifts', target: 'collection', collection_id: 4 },
          },
          {
            type: 'testimonials',
            items: [{ quote: 'Lovely', name: 'Ada', extra: 1 }],
          },
          {
            type: 'rich_text',
            id: 'promo',
            text: '<b>Hi</b>\r\nthere',
            enabled: false,
            show_on: 'mobile',
          },
          {
            type: 'new_arrivals',
            variant: 'list',
            limit: 8,
            image: 'https://cdn.example/ignored.png',
          },
        ],
      },
    });
    const [hero, promo, testi, rich, arrivals] = s.homepage!.blocks;
    expect(hero).toMatchObject({
      id: 'hero-1',
      heading: 'Big sale',
      variant: 'full',
      enabled: true,
      show_on: 'all',
    });
    expect(promo).toMatchObject({
      id: 'promo',
      variant: 'wide',
      button: { label: 'Gifts', target: 'collection', collection_id: 4 },
    });
    expect(testi.items).toEqual([{ quote: 'Lovely', name: 'Ada' }]);
    // Duplicate id renamed; text kept as plain text (rendered escaped)
    expect(rich).toMatchObject({
      id: 'rich-text-1',
      text: '<b>Hi</b>\nthere',
      enabled: false,
      show_on: 'mobile',
    });
    // Fields a type doesn't take are dropped
    expect(arrivals.image).toBeUndefined();
    expect(arrivals.limit).toBe(8);
  });

  it('refuses bad sections', () => {
    expect(problems({ homepage: { blocks: [{ type: 'iframe' }] } })).toEqual([
      'homepage.blocks[0].type',
    ]);
    expect(
      problems({
        homepage: { blocks: [{ type: 'hero', variant: 'parallax' }] },
      }),
    ).toEqual(['homepage.blocks[0].variant']);
    expect(
      problems({
        homepage: { blocks: [{ type: 'hero', image: 'javascript:alert(1)' }] },
      }),
    ).toEqual(['homepage.blocks[0].image']);
    expect(
      problems({
        homepage: {
          blocks: [
            {
              type: 'hero',
              button: { label: 'Go', target: 'https://evil.example' },
            },
          ],
        },
      }),
    ).toContain('homepage.blocks[0].button');
    expect(
      problems({
        homepage: {
          blocks: [
            { type: 'hero', button: { label: 'Go', target: 'collection' } },
          ],
        },
      }),
    ).toContain('homepage.blocks[0].button.collection_id');
    expect(
      problems({
        homepage: { blocks: [{ type: 'new_arrivals', limit: 500 }] },
      }),
    ).toEqual(['homepage.blocks[0].limit']);
    expect(
      problems({
        homepage: { blocks: [{ type: 'about', heading: 'x'.repeat(81) }] },
      }),
    ).toEqual(['homepage.blocks[0].heading']);
    expect(
      problems({
        homepage: {
          blocks: Array.from({ length: 21 }, () => ({ type: 'about' })),
        },
      }),
    ).toEqual(['homepage.blocks']);
  });

  it('only accepts images the caller allows (the business’s own uploads)', () => {
    const mine = (u: string) => u.startsWith('https://cdn.example/vendor/7/');
    expect(
      problems(
        { seo: { share_image: 'https://cdn.example/vendor/8/x.png' } },
        { imageAllowed: mine },
      ),
    ).toEqual(['seo.share_image']);
    const s = ok(
      { brand: { favicon: 'https://cdn.example/vendor/7/f.png' } },
      { imageAllowed: mine },
    );
    expect(designImages(s)).toEqual(['https://cdn.example/vendor/7/f.png']);
  });

  it('cleans social handles and footer links', () => {
    expect(
      socialHandle('instagram', 'https://www.instagram.com/mama.put/?hl=en'),
    ).toBe('mama.put');
    expect(socialHandle('instagram', '@mama_put')).toBe('mama_put');
    expect(socialHandle('instagram', 'https://evil.example/mama')).toBeNull();
    expect(socialHandle('whatsapp', '+234 801 234 5678')).toBe(
      '+2348012345678',
    );
    expect(socialHandle('x', 'twitter.com/mamaput')).toBe('mamaput');
    const s = ok({
      social: { instagram: '@shop', tiktok: '' },
      footer: { links: [{ label: 'About us', target: 'about' }] },
    });
    expect(s.social).toEqual({ instagram: 'shop' });
    expect(s.footer.links).toEqual([{ label: 'About us', target: 'about' }]);
    expect(problems({ social: { facebook: 'not a handle!' } })).toEqual([
      'social.facebook',
    ]);
    expect(
      problems({
        footer: { links: [{ label: 'x', target: 'https://evil.example' }] },
      }),
    ).toContain('footer.links[0].target');
  });

  it('switching preset resets the look and keeps the content', () => {
    const s = ok({
      preset: 'bold',
      colors: { primary: '#123456' },
      card: { style: 'minimal' },
      brand: { name_display: 'logo', favicon: 'https://cdn.example/f.png' },
      homepage: {
        blocks: [
          { type: 'brand_story', heading: 'Since 1999', text: 'Our tale' },
        ],
      },
      social: { instagram: 'shop' },
      seo: { title: 'Shop' },
    });
    const next = applyPreset(s, 'luxury');
    expect(next.preset).toBe('luxury');
    expect(next.colors).toBeUndefined();
    expect(next.card).toBeUndefined();
    expect(next.brand).toEqual(s.brand);
    expect(next.homepage).toEqual(s.homepage);
    expect(next.social).toEqual(s.social);
    expect(next.seo).toEqual(s.seo);
    expect(resolveDesign(next).colors.primary).toBe(
      PRESETS.luxury.tokens.colors.primary,
    );
    // Never customised: the homepage follows the new preset
    expect(
      resolveDesign(applyPreset(defaultSettings(), 'editorial')).homepage
        .blocks[0].type,
    ).toBe('hero');
  });

  it('a stored design round-trips unchanged (safe to re-check on read)', () => {
    const s = ok({
      preset: 'natural',
      homepage: { blocks: [{ type: 'contact' }] },
      footer: { about: 'Hi' },
    });
    expect(ok(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it('derives readable colours', () => {
    expect(onColor('#ffff00')).toBe('#111111');
    expect(onColor('#1d4ed8')).toBe('#ffffff');
    expect(
      contrast(readableOn('#facc15', '#ffffff'), '#ffffff'),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('the catalogue lists every option the editor needs', () => {
    const c = designCatalogue();
    expect(c.presets).toHaveLength(7);
    expect(c.fonts.length).toBeGreaterThanOrEqual(10);
    expect(c.blocks.map((b) => b.type)).toContain('testimonials');
    expect(c.options.card_style).toEqual([
      'standard',
      'editorial',
      'minimal',
      'image',
    ]);
  });
});

describe('preset homepages', () => {
  it('round-trip through the checker unchanged', () => {
    for (const p of Object.values(PRESETS)) {
      const r = normaliseDesign({ homepage: { blocks: p.blocks } });
      expect(r.problems).toEqual([]);
      expect(r.settings.homepage!.blocks).toEqual(p.blocks);
    }
  });
});
