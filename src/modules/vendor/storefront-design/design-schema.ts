/**
 * A business's storefront design: what a vendor may choose, how a saved
 * choice is checked, and how it becomes the full set of tokens the storefront
 * renders. Pure (no database), so the vendor API, the public API and the
 * preview all use the same rules.
 *
 * A design is structured data, never CSS, HTML or script: colours are hex,
 * fonts / presets / layouts come from fixed lists, text is plain and length
 * limited, links are internal targets, images must be uploaded media.
 *
 * Stored shape (`DesignSettings`): a preset plus the vendor's overrides and
 * content. Public shape (`ResolvedDesign`): every token filled in. Changing
 * preset resets only the look; content (blocks, text, images, links) stays.
 *
 * Versioning: `schema_version` is stored with each design. Reading an older
 * version fills new options from defaults (`normaliseDesign` drops unknown
 * keys and applies defaults), so new options never break saved designs.
 */

export const DESIGN_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

/** Open-licence (SIL OFL) fonts the storefront self-hosts. */
export const FONTS = {
  inter: { label: 'Inter', category: 'sans' },
  dm_sans: { label: 'DM Sans', category: 'sans' },
  manrope: { label: 'Manrope', category: 'sans' },
  work_sans: { label: 'Work Sans', category: 'sans' },
  outfit: { label: 'Outfit', category: 'sans' },
  space_grotesk: { label: 'Space Grotesk', category: 'sans' },
  nunito: { label: 'Nunito', category: 'rounded' },
  lora: { label: 'Lora', category: 'serif' },
  playfair_display: { label: 'Playfair Display', category: 'serif' },
  cormorant_garamond: { label: 'Cormorant Garamond', category: 'serif' },
  fraunces: { label: 'Fraunces', category: 'serif' },
  libre_baskerville: { label: 'Libre Baskerville', category: 'serif' },
} as const;
export type FontId = keyof typeof FONTS;
const FONT_IDS = Object.keys(FONTS) as FontId[];

export const COLOR_KEYS = [
  'primary',
  'secondary',
  'accent',
  'background',
  'surface',
  'text',
  'muted',
] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export type Colors = Record<ColorKey, string>;

const SCALES = ['compact', 'regular', 'large'] as const;
const BUTTON_SHAPES = ['square', 'rounded', 'pill'] as const;
const BUTTON_STYLES = ['solid', 'outline', 'soft'] as const;
const CARD_RADII = [0, 8, 16, 24] as const;
const BORDERS = ['none', 'hairline', 'strong'] as const;
const SHADOWS = ['none', 'soft', 'lifted'] as const;
const HEADER_LAYOUTS = ['classic', 'centered', 'banner'] as const;
const NAME_DISPLAY = ['logo_and_name', 'logo', 'name'] as const;
export const CARD_STYLES = [
  'standard',
  'editorial',
  'minimal',
  'image',
] as const;
const ASPECTS = ['1:1', '4:5', '3:4', '16:9'] as const;
const FITS = ['cover', 'contain'] as const;
const HOVERS = ['none', 'zoom', 'second_image'] as const;
const TITLE_PLACEMENT = ['below', 'overlay'] as const;
const PRICE_PLACEMENT = ['below_title', 'inline'] as const;
const GALLERIES = ['thumbs_below', 'thumbs_left', 'stacked'] as const;
const INFO_PLACEMENT = ['right', 'below'] as const;
const SHOW_ON = ['all', 'desktop', 'mobile'] as const;
const PRODUCT_VARIANTS = ['grid', 'carousel', 'editorial', 'list'] as const;
const TARGETS = [
  'products',
  'collection',
  'about',
  'reviews',
  'services',
] as const;
export const SOCIAL_KEYS = [
  'instagram',
  'tiktok',
  'x',
  'facebook',
  'whatsapp',
  'youtube',
] as const;

type ProductList =
  | 'new_arrivals'
  | 'best_sellers'
  | 'featured_products'
  | 'on_sale'
  | 'services';

/** Homepage block types: their layouts and the fields each one takes. */
export const BLOCKS = {
  hero: {
    label: 'Hero banner',
    variants: ['split', 'full', 'minimal'],
    fields: ['heading', 'text', 'image', 'button'],
  },
  collections: {
    label: 'Featured collections',
    variants: ['rails', 'tiles'],
    fields: ['heading', 'text', 'collection_ids', 'limit'],
  },
  new_arrivals: {
    label: 'New arrivals',
    variants: PRODUCT_VARIANTS,
    fields: ['heading', 'text', 'limit'],
  },
  best_sellers: {
    label: 'Best sellers',
    variants: PRODUCT_VARIANTS,
    fields: ['heading', 'text', 'limit'],
  },
  featured_products: {
    label: 'Featured products',
    variants: PRODUCT_VARIANTS,
    fields: ['heading', 'text', 'limit'],
  },
  on_sale: {
    label: 'On sale',
    variants: PRODUCT_VARIANTS,
    fields: ['heading', 'text', 'limit'],
  },
  categories: {
    label: 'Product categories',
    variants: ['tiles', 'chips'],
    fields: ['heading', 'text'],
  },
  promo_banner: {
    label: 'Promotional banner',
    variants: ['wide', 'split'],
    fields: ['heading', 'text', 'image', 'button'],
  },
  brand_story: {
    label: 'Brand story',
    variants: ['image_left', 'image_right', 'centered'],
    fields: ['heading', 'text', 'image'],
  },
  about: {
    label: 'About the business',
    variants: ['standard'],
    fields: ['heading', 'text'],
  },
  services: {
    label: 'Services and bookings',
    variants: PRODUCT_VARIANTS,
    fields: ['heading', 'text', 'limit'],
  },
  reviews: {
    label: 'Customer reviews',
    variants: ['cards', 'list'],
    fields: ['heading', 'limit'],
  },
  testimonials: {
    label: 'Testimonials',
    variants: ['cards', 'quote'],
    fields: ['heading', 'items'],
  },
  social: {
    label: 'Social media links',
    variants: ['icons', 'buttons'],
    fields: ['heading', 'text'],
  },
  contact: {
    label: 'Contact information',
    variants: ['standard'],
    fields: ['heading', 'text'],
  },
  rich_text: {
    label: 'Custom content',
    variants: ['standard', 'narrow'],
    fields: ['heading', 'text'],
  },
} as const;
export type BlockType = keyof typeof BLOCKS;
const BLOCK_TYPES = Object.keys(BLOCKS) as BlockType[];
export const PRODUCT_LIST_BLOCKS: readonly ProductList[] = [
  'new_arrivals',
  'best_sellers',
  'featured_products',
  'on_sale',
  'services',
];

export const LIMITS = {
  blocks: 20,
  heading: 80,
  text: 2000,
  rich_text: 4000,
  button_label: 30,
  testimonials: 6,
  quote: 300,
  person: 60,
  footer_links: 6,
  link_label: 30,
  seo_title: 70,
  seo_description: 160,
  footer_about: 500,
  collection_ids: 12,
  social_handle: 100,
  products_min: 4,
  products_max: 24,
} as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BlockButton {
  label: string;
  target: (typeof TARGETS)[number];
  collection_id?: number;
}
export interface Testimonial {
  quote: string;
  name: string;
  detail?: string;
}
export interface Block {
  id: string;
  type: BlockType;
  enabled: boolean;
  show_on: (typeof SHOW_ON)[number];
  variant: string;
  heading?: string;
  text?: string;
  image?: string;
  button?: BlockButton;
  collection_ids?: number[];
  limit?: number;
  items?: Testimonial[];
}

export interface Tokens {
  colors: Colors;
  typography: {
    heading: FontId;
    body: FontId;
    ui: FontId;
    scale: (typeof SCALES)[number];
  };
  shape: {
    button: (typeof BUTTON_SHAPES)[number];
    button_style: (typeof BUTTON_STYLES)[number];
    card_radius: (typeof CARD_RADII)[number];
    border: (typeof BORDERS)[number];
    shadow: (typeof SHADOWS)[number];
  };
  header: { layout: (typeof HEADER_LAYOUTS)[number]; show_cover: boolean };
  card: {
    style: (typeof CARD_STYLES)[number];
    aspect: (typeof ASPECTS)[number];
    fit: (typeof FITS)[number];
    hover: (typeof HOVERS)[number];
    title: (typeof TITLE_PLACEMENT)[number];
    price: (typeof PRICE_PLACEMENT)[number];
    show: {
      discount_badge: boolean;
      section_labels: boolean;
      rating: boolean;
      quick_view: boolean;
      add_to_cart: boolean;
      book: boolean;
    };
  };
  product_page: {
    gallery: (typeof GALLERIES)[number];
    info: (typeof INFO_PLACEMENT)[number];
    show: { related: boolean; reviews: boolean; delivery_info: boolean };
  };
  service_page: {
    gallery: (typeof GALLERIES)[number];
    show: { provider: boolean; related: boolean };
  };
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object
    ? T[K] extends unknown[]
      ? T[K]
      : DeepPartial<T[K]>
    : T[K];
};

/** What is stored: a preset, the vendor's overrides, and their content. */
export interface DesignSettings extends DeepPartial<Tokens> {
  schema_version: number;
  preset: PresetId;
  brand: {
    name_display: (typeof NAME_DISPLAY)[number];
    favicon: string | null;
  };
  /** null: the preset's default homepage. */
  homepage: { blocks: Block[] } | null;
  footer: {
    about: string | null;
    show_social: boolean;
    show_contact: boolean;
    links: { label: string; target: BlockButton['target'] }[];
  };
  social: Partial<Record<(typeof SOCIAL_KEYS)[number], string>>;
  seo: {
    title: string | null;
    description: string | null;
    share_image: string | null;
  };
}

/** What the storefront renders: every token, derived colours and content. */
export interface ResolvedDesign extends Tokens {
  schema_version: number;
  preset: PresetId;
  derived: {
    on_primary: string;
    primary_ink: string;
    line: string;
    surface_muted: string;
  };
  brand: DesignSettings['brand'];
  homepage: { blocks: Block[] };
  footer: DesignSettings['footer'];
  social: DesignSettings['social'];
  seo: DesignSettings['seo'];
}

// ---------------------------------------------------------------------------
// Presets: complete design systems (colours, type, shape, cards, layout)
// ---------------------------------------------------------------------------

const ALL_ON = {
  discount_badge: true,
  section_labels: true,
  rating: true,
  quick_view: false,
  add_to_cart: true,
  book: true,
};

function block(
  type: BlockType,
  variant: string,
  extra: Partial<Block> = {},
): Block {
  return {
    id: type.replace(/_/g, '-'),
    type,
    enabled: true,
    show_on: 'all',
    variant,
    ...extra,
  };
}

/** Today's shop page, as blocks: what a business sees before it designs anything. */
export const CLASSIC_BLOCKS: Block[] = [
  block('featured_products', 'carousel', { heading: 'Featured', limit: 12 }),
  block('on_sale', 'carousel', { heading: 'On sale', limit: 12 }),
  block('collections', 'rails', { limit: 8 }),
  block('categories', 'tiles', { heading: 'Shop by category' }),
  block('new_arrivals', 'grid', { heading: 'New arrivals', limit: 8 }),
];

export const PRESETS = {
  minimal: {
    label: 'Minimal',
    description:
      'Quiet, airy and product-first: plenty of white space, simple type, no frills.',
    tokens: {
      colors: {
        primary: '#111111',
        secondary: '#525252',
        accent: '#2563eb',
        background: '#ffffff',
        surface: '#ffffff',
        text: '#111111',
        muted: '#5f5f5f',
      },
      typography: {
        heading: 'inter',
        body: 'inter',
        ui: 'inter',
        scale: 'regular',
      },
      shape: {
        button: 'square',
        button_style: 'solid',
        card_radius: 0,
        border: 'hairline',
        shadow: 'none',
      },
      header: { layout: 'centered', show_cover: false },
      card: {
        style: 'minimal',
        aspect: '4:5',
        fit: 'cover',
        hover: 'second_image',
        title: 'below',
        price: 'below_title',
        show: { ...ALL_ON, section_labels: false },
      },
      product_page: {
        gallery: 'stacked',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'thumbs_below',
        show: { provider: true, related: true },
      },
    },
    blocks: [
      block('hero', 'minimal', {
        heading: 'New season',
        button: { label: 'Shop all', target: 'products' },
      }),
      block('new_arrivals', 'grid', { heading: 'New arrivals', limit: 8 }),
      block('collections', 'tiles', { limit: 6 }),
    ],
  },
  editorial: {
    label: 'Editorial',
    description:
      'Magazine-like: serif headlines, large imagery and room for your story.',
    tokens: {
      colors: {
        primary: '#1f2937',
        secondary: '#7c5c3b',
        accent: '#b45309',
        background: '#faf7f2',
        surface: '#ffffff',
        text: '#1c1917',
        muted: '#57534e',
      },
      typography: {
        heading: 'playfair_display',
        body: 'lora',
        ui: 'dm_sans',
        scale: 'large',
      },
      shape: {
        button: 'square',
        button_style: 'outline',
        card_radius: 0,
        border: 'none',
        shadow: 'none',
      },
      header: { layout: 'banner', show_cover: true },
      card: {
        style: 'editorial',
        aspect: '3:4',
        fit: 'cover',
        hover: 'zoom',
        title: 'below',
        price: 'inline',
        show: ALL_ON,
      },
      product_page: {
        gallery: 'stacked',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'stacked',
        show: { provider: true, related: true },
      },
    },
    blocks: [
      block('hero', 'full', {
        heading: 'Our latest edit',
        button: { label: 'Explore', target: 'products' },
      }),
      block('brand_story', 'image_left', { heading: 'Our story' }),
      block('featured_products', 'editorial', {
        heading: 'Editor’s picks',
        limit: 4,
      }),
      block('collections', 'tiles', { limit: 6 }),
      block('new_arrivals', 'grid', { heading: 'Just in', limit: 8 }),
    ],
  },
  modern: {
    label: 'Modern Commerce',
    description:
      'Clean, confident and built to sell: clear prices, quick add-to-cart, busy rails.',
    tokens: {
      colors: {
        primary: '#ea580c',
        secondary: '#0f172a',
        accent: '#0d9488',
        background: '#f8fafc',
        surface: '#ffffff',
        text: '#0f172a',
        muted: '#475569',
      },
      typography: {
        heading: 'manrope',
        body: 'inter',
        ui: 'manrope',
        scale: 'regular',
      },
      shape: {
        button: 'rounded',
        button_style: 'solid',
        card_radius: 16,
        border: 'hairline',
        shadow: 'soft',
      },
      header: { layout: 'classic', show_cover: true },
      card: {
        style: 'standard',
        aspect: '1:1',
        fit: 'cover',
        hover: 'zoom',
        title: 'below',
        price: 'below_title',
        show: { ...ALL_ON, quick_view: true },
      },
      product_page: {
        gallery: 'thumbs_below',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'thumbs_below',
        show: { provider: true, related: true },
      },
    },
    blocks: CLASSIC_BLOCKS,
  },
  luxury: {
    label: 'Luxury',
    description:
      'Dark, refined and spacious: elegant serif type, gold accents, slow reveals.',
    tokens: {
      colors: {
        primary: '#a16207',
        secondary: '#1c1917',
        accent: '#854d0e',
        background: '#fbfaf8',
        surface: '#ffffff',
        text: '#1c1917',
        muted: '#57534e',
      },
      typography: {
        heading: 'cormorant_garamond',
        body: 'manrope',
        ui: 'manrope',
        scale: 'large',
      },
      shape: {
        button: 'square',
        button_style: 'outline',
        card_radius: 0,
        border: 'none',
        shadow: 'none',
      },
      header: { layout: 'centered', show_cover: true },
      card: {
        style: 'image',
        aspect: '3:4',
        fit: 'cover',
        hover: 'second_image',
        title: 'below',
        price: 'below_title',
        show: { ...ALL_ON, section_labels: false, rating: false },
      },
      product_page: {
        gallery: 'thumbs_left',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'stacked',
        show: { provider: true, related: false },
      },
    },
    blocks: [
      block('hero', 'full', {
        heading: 'Crafted to last',
        button: { label: 'Discover', target: 'products' },
      }),
      block('featured_products', 'editorial', {
        heading: 'Signature pieces',
        limit: 4,
      }),
      block('brand_story', 'centered', { heading: 'The house' }),
      block('collections', 'tiles', { limit: 4 }),
    ],
  },
  boutique: {
    label: 'Boutique',
    description:
      'Warm and personal: soft colours, rounded shapes and a friendly voice.',
    tokens: {
      colors: {
        primary: '#be185d',
        secondary: '#7c3aed',
        accent: '#db2777',
        background: '#fff7f9',
        surface: '#ffffff',
        text: '#3b0a1f',
        muted: '#6b4a57',
      },
      typography: {
        heading: 'fraunces',
        body: 'nunito',
        ui: 'nunito',
        scale: 'regular',
      },
      shape: {
        button: 'pill',
        button_style: 'solid',
        card_radius: 24,
        border: 'none',
        shadow: 'soft',
      },
      header: { layout: 'centered', show_cover: true },
      card: {
        style: 'standard',
        aspect: '4:5',
        fit: 'cover',
        hover: 'zoom',
        title: 'below',
        price: 'below_title',
        show: ALL_ON,
      },
      product_page: {
        gallery: 'thumbs_below',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'thumbs_below',
        show: { provider: true, related: true },
      },
    },
    blocks: [
      block('hero', 'split', {
        heading: 'Made with love',
        button: { label: 'Shop now', target: 'products' },
      }),
      block('collections', 'rails', { limit: 6 }),
      block('testimonials', 'cards', { heading: 'Kind words', items: [] }),
      block('new_arrivals', 'carousel', { heading: 'New in', limit: 12 }),
      block('social', 'buttons', { heading: 'Follow along' }),
    ],
  },
  bold: {
    label: 'Bold and Expressive',
    description:
      'Loud and graphic: strong colour, heavy type, big blocks that stop the scroll.',
    tokens: {
      colors: {
        primary: '#4f46e5',
        secondary: '#111827',
        accent: '#db2777',
        background: '#fffbeb',
        surface: '#ffffff',
        text: '#111827',
        muted: '#4b5563',
      },
      typography: {
        heading: 'space_grotesk',
        body: 'work_sans',
        ui: 'space_grotesk',
        scale: 'large',
      },
      shape: {
        button: 'square',
        button_style: 'solid',
        card_radius: 8,
        border: 'strong',
        shadow: 'lifted',
      },
      header: { layout: 'banner', show_cover: true },
      card: {
        style: 'standard',
        aspect: '1:1',
        fit: 'cover',
        hover: 'zoom',
        title: 'below',
        price: 'inline',
        show: { ...ALL_ON, quick_view: true },
      },
      product_page: {
        gallery: 'thumbs_below',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'thumbs_below',
        show: { provider: true, related: true },
      },
    },
    blocks: [
      block('hero', 'full', {
        heading: 'Turn it up',
        button: { label: 'Shop the drop', target: 'products' },
      }),
      block('promo_banner', 'wide', { heading: 'This week only' }),
      block('best_sellers', 'carousel', { heading: 'Best sellers', limit: 12 }),
      block('collections', 'tiles', { limit: 6 }),
      block('new_arrivals', 'grid', { heading: 'Fresh drops', limit: 8 }),
    ],
  },
  natural: {
    label: 'Natural and Organic',
    description:
      'Earthy and calm: greens and creams, gentle serif headings, rounded corners.',
    tokens: {
      colors: {
        primary: '#3f6212',
        secondary: '#78350f',
        accent: '#15803d',
        background: '#f7f5ee',
        surface: '#ffffff',
        text: '#1f2a14',
        muted: '#55604a',
      },
      typography: {
        heading: 'lora',
        body: 'work_sans',
        ui: 'work_sans',
        scale: 'regular',
      },
      shape: {
        button: 'rounded',
        button_style: 'soft',
        card_radius: 16,
        border: 'hairline',
        shadow: 'none',
      },
      header: { layout: 'classic', show_cover: true },
      card: {
        style: 'standard',
        aspect: '4:5',
        fit: 'cover',
        hover: 'none',
        title: 'below',
        price: 'below_title',
        show: ALL_ON,
      },
      product_page: {
        gallery: 'thumbs_below',
        info: 'right',
        show: { related: true, reviews: true, delivery_info: true },
      },
      service_page: {
        gallery: 'thumbs_below',
        show: { provider: true, related: true },
      },
    },
    blocks: [
      block('hero', 'split', {
        heading: 'Good things, naturally',
        button: { label: 'Shop now', target: 'products' },
      }),
      block('brand_story', 'image_right', { heading: 'Where it comes from' }),
      block('categories', 'chips', { heading: 'Browse' }),
      block('new_arrivals', 'grid', { heading: 'Fresh this week', limit: 8 }),
      block('reviews', 'cards', { heading: 'What customers say', limit: 6 }),
    ],
  },
} satisfies Record<
  string,
  { label: string; description: string; tokens: Tokens; blocks: Block[] }
>;
export type PresetId = keyof typeof PRESETS;
const PRESET_IDS = Object.keys(PRESETS) as PresetId[];
export const DEFAULT_PRESET: PresetId = 'modern';

/** A new business's starting point: Modern Commerce with today's shop page. */
export function defaultSettings(): DesignSettings {
  return {
    schema_version: DESIGN_SCHEMA_VERSION,
    preset: DEFAULT_PRESET,
    brand: { name_display: 'logo_and_name', favicon: null },
    homepage: null,
    footer: { about: null, show_social: true, show_contact: true, links: [] },
    social: {},
    seo: { title: null, description: null, share_image: null },
  };
}

// ---------------------------------------------------------------------------
// Colour: WCAG contrast
// ---------------------------------------------------------------------------

const HEX = /^#[0-9a-f]{6}$/;

function channels(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG 2 contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function mix(a: string, b: string, t: number): string {
  const [ca, cb] = [channels(a), channels(b)];
  return (
    '#' +
    ca
      .map((v, i) =>
        Math.round(v + (cb[i] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
/** Black or white, whichever reads better on `bg`. */
export function onColor(bg: string): string {
  return contrast(bg, '#ffffff') >= contrast(bg, '#111111')
    ? '#ffffff'
    : '#111111';
}
/** `color` darkened (or lightened) until it reads on `bg` at 4.5:1: for links and prices in the brand colour. */
export function readableOn(color: string, bg: string): string {
  const toward = luminance(bg) > 0.4 ? '#000000' : '#ffffff';
  for (let t = 0; t <= 1; t += 0.05) {
    const c = mix(color, toward, t);
    if (contrast(c, bg) >= 4.5) return c;
  }
  return toward;
}

/** The pairs that must be readable (WCAG AA body text, 4.5:1). */
export function contrastProblems(
  c: Colors,
): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const need = (fg: ColorKey, bg: ColorKey, what: string) => {
    const r = contrast(c[fg], c[bg]);
    if (r < 4.5)
      out.push({
        path: `colors.${fg}`,
        message: `${what} is hard to read (contrast ${r.toFixed(1)}:1, needs 4.5:1).`,
      });
  };
  need('text', 'background', 'Text on the page background');
  need('text', 'surface', 'Text on cards and panels');
  need('muted', 'background', 'Secondary text on the page background');
  need('muted', 'surface', 'Secondary text on cards and panels');
  return out;
}

// ---------------------------------------------------------------------------
// Checking a saved design
// ---------------------------------------------------------------------------

export interface DesignProblem {
  path: string;
  message: string;
}

export interface NormaliseOptions {
  /** Accepts an image URL (e.g. "one of this business's uploads"). Default: https only. */
  imageAllowed?: (url: string) => boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

class Reader {
  problems: DesignProblem[] = [];
  constructor(private readonly opts: NormaliseOptions) {}

  fail(path: string, message: string) {
    this.problems.push({ path, message });
  }
  oneOf<T extends string | number>(
    v: unknown,
    list: readonly T[],
    path: string,
  ): T | undefined {
    if (v === undefined || v === null) return undefined;
    if ((list as readonly unknown[]).includes(v)) return v as T;
    this.fail(path, `Must be one of: ${list.join(', ')}.`);
    return undefined;
  }
  bool(v: unknown, path: string): boolean | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'boolean') return v;
    this.fail(path, 'Must be true or false.');
    return undefined;
  }
  /** Plain text: trimmed, control characters removed, length capped. Blank → null. */
  text(v: unknown, max: number, path: string): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'string') {
      this.fail(path, 'Must be text.');
      return undefined;
    }
    // eslint-disable-next-line no-control-regex
    const t = v
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/\r\n?/g, '\n')
      .trim();
    if (!t) return null;
    if (t.length > max) {
      this.fail(path, `Keep it under ${max} characters (now ${t.length}).`);
      return undefined;
    }
    return t;
  }
  color(v: unknown, path: string): string | undefined {
    if (v === undefined || v === null) return undefined;
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    const full = /^#[0-9a-f]{3}$/.test(s)
      ? '#' + [...s.slice(1)].map((c) => c + c).join('')
      : s;
    if (HEX.test(full)) return full;
    this.fail(path, 'Must be a colour like #1a2b3c.');
    return undefined;
  }
  image(v: unknown, path: string): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    if (typeof v !== 'string' || v.length > 500) {
      this.fail(path, 'Must be an uploaded image.');
      return undefined;
    }
    let ok = false;
    try {
      const u = new URL(v);
      ok =
        u.protocol === 'https:' ||
        (u.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(u.hostname));
    } catch {
      ok = false;
    }
    if (!ok || (this.opts.imageAllowed && !this.opts.imageAllowed(v))) {
      this.fail(path, 'Use an image uploaded for this shop.');
      return undefined;
    }
    return v;
  }
  int(v: unknown, min: number, max: number, path: string): number | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max)
      return v;
    this.fail(path, `Must be a whole number from ${min} to ${max}.`);
    return undefined;
  }
}

function pick<T extends object>(o: T): T {
  return Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as T;
}

function readButton(
  r: Reader,
  v: unknown,
  path: string,
): BlockButton | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) {
    r.fail(path, 'Must be a button.');
    return undefined;
  }
  const label = r.text(v.label, LIMITS.button_label, `${path}.label`);
  const target = r.oneOf(v.target, TARGETS, `${path}.target`);
  if (!label || !target) {
    r.fail(path, 'A button needs a label and where it goes.');
    return undefined;
  }
  const button: BlockButton = { label, target };
  if (target === 'collection') {
    const id = r.int(
      v.collection_id,
      1,
      2_147_483_647,
      `${path}.collection_id`,
    );
    if (!id) {
      r.fail(
        `${path}.collection_id`,
        'Choose the collection this button opens.',
      );
      return undefined;
    }
    button.collection_id = id;
  }
  return button;
}

function readBlock(
  r: Reader,
  v: unknown,
  i: number,
  seen: Set<string>,
): Block | undefined {
  const path = `homepage.blocks[${i}]`;
  if (!isObj(v)) {
    r.fail(path, 'Must be a section.');
    return undefined;
  }
  const type = r.oneOf(v.type, BLOCK_TYPES, `${path}.type`);
  if (!type) {
    if (v.type === undefined) r.fail(`${path}.type`, 'Choose a section type.');
    return undefined;
  }
  const spec = BLOCKS[type];
  let id = typeof v.id === 'string' ? v.id.trim().toLowerCase() : '';
  if (!BLOCK_ID.test(id) || seen.has(id)) {
    let n = 1;
    while (seen.has(`${type.replace(/_/g, '-')}-${n}`)) n++;
    id = `${type.replace(/_/g, '-')}-${n}`;
  }
  seen.add(id);
  const fields = spec.fields as readonly string[];
  const out: Block = {
    id,
    type,
    enabled: r.bool(v.enabled, `${path}.enabled`) ?? true,
    show_on: r.oneOf(v.show_on, SHOW_ON, `${path}.show_on`) ?? 'all',
    variant:
      r.oneOf(
        v.variant,
        spec.variants as readonly string[],
        `${path}.variant`,
      ) ?? spec.variants[0],
  };
  if (fields.includes('heading')) {
    const h = r.text(v.heading, LIMITS.heading, `${path}.heading`);
    if (h) out.heading = h;
  }
  if (fields.includes('text')) {
    const t = r.text(
      v.text,
      type === 'rich_text' ? LIMITS.rich_text : LIMITS.text,
      `${path}.text`,
    );
    if (t) out.text = t;
  }
  if (fields.includes('image')) {
    const img = r.image(v.image, `${path}.image`);
    if (img) out.image = img;
  }
  if (fields.includes('button')) {
    const b = readButton(r, v.button, `${path}.button`);
    if (b) out.button = b;
  }
  if (fields.includes('limit')) {
    const [min, max] =
      type === 'collections'
        ? [1, LIMITS.collection_ids]
        : type === 'reviews'
          ? [1, 12]
          : [LIMITS.products_min, LIMITS.products_max];
    const n = r.int(v.limit, min, max, `${path}.limit`);
    if (n) out.limit = n;
  }
  if (
    fields.includes('collection_ids') &&
    v.collection_ids !== undefined &&
    v.collection_ids !== null
  ) {
    if (
      !Array.isArray(v.collection_ids) ||
      v.collection_ids.length > LIMITS.collection_ids
    ) {
      r.fail(
        `${path}.collection_ids`,
        `Choose up to ${LIMITS.collection_ids} collections.`,
      );
    } else {
      const ids = v.collection_ids.map((x, j) =>
        r.int(x, 1, 2_147_483_647, `${path}.collection_ids[${j}]`),
      );
      if (ids.every((x) => x !== undefined))
        out.collection_ids = [...new Set(ids as number[])];
    }
  }
  if (fields.includes('items')) {
    const items = v.items ?? [];
    if (!Array.isArray(items) || items.length > LIMITS.testimonials) {
      r.fail(`${path}.items`, `Add up to ${LIMITS.testimonials} testimonials.`);
    } else {
      out.items = [];
      items.forEach((it, j) => {
        const p = `${path}.items[${j}]`;
        if (!isObj(it)) return r.fail(p, 'Must be a testimonial.');
        const quote = r.text(it.quote, LIMITS.quote, `${p}.quote`);
        const name = r.text(it.name, LIMITS.person, `${p}.name`);
        const detail = r.text(it.detail, LIMITS.person, `${p}.detail`);
        if (!quote || !name)
          return r.fail(p, 'A testimonial needs the words and who said them.');
        out.items!.push(detail ? { quote, name, detail } : { quote, name });
      });
    }
  }
  return out;
}

/**
 * Checks a design sent by a vendor (or loaded from storage) and returns it in
 * the stored shape: unknown keys dropped, defaults filled, problems listed.
 * A design with problems must not be saved.
 */
export function normaliseDesign(
  input: unknown,
  opts: NormaliseOptions = {},
): { settings: DesignSettings; problems: DesignProblem[] } {
  const r = new Reader(opts);
  const v = isObj(input) ? input : {};
  if (!isObj(input)) r.fail('', 'Must be a design.');
  const base = defaultSettings();

  const preset = r.oneOf(v.preset, PRESET_IDS, 'preset') ?? base.preset;
  const out: DesignSettings = { ...base, preset };

  const group = <K extends string>(
    key: K,
    read: (g: Record<string, unknown>, p: string) => object,
  ) => {
    const g = v[key];
    if (g === undefined || g === null) return undefined;
    if (!isObj(g)) {
      r.fail(key, 'Must be a group of settings.');
      return undefined;
    }
    const res = pick(read(g, key));
    return Object.keys(res).length ? res : undefined;
  };

  const colors = group('colors', (g, p) =>
    Object.fromEntries(COLOR_KEYS.map((k) => [k, r.color(g[k], `${p}.${k}`)])),
  );
  if (colors) out.colors = colors as Partial<Colors>;
  const typography = group('typography', (g, p) => ({
    heading: r.oneOf(g.heading, FONT_IDS, `${p}.heading`),
    body: r.oneOf(g.body, FONT_IDS, `${p}.body`),
    ui: r.oneOf(g.ui, FONT_IDS, `${p}.ui`),
    scale: r.oneOf(g.scale, SCALES, `${p}.scale`),
  }));
  if (typography) out.typography = typography;
  const shape = group('shape', (g, p) => ({
    button: r.oneOf(g.button, BUTTON_SHAPES, `${p}.button`),
    button_style: r.oneOf(g.button_style, BUTTON_STYLES, `${p}.button_style`),
    card_radius: r.oneOf(g.card_radius, CARD_RADII, `${p}.card_radius`),
    border: r.oneOf(g.border, BORDERS, `${p}.border`),
    shadow: r.oneOf(g.shadow, SHADOWS, `${p}.shadow`),
  }));
  if (shape) out.shape = shape;
  const header = group('header', (g, p) => ({
    layout: r.oneOf(g.layout, HEADER_LAYOUTS, `${p}.layout`),
    show_cover: r.bool(g.show_cover, `${p}.show_cover`),
  }));
  if (header) out.header = header;
  const showGroup = (g: unknown, keys: readonly string[], p: string) =>
    isObj(g)
      ? pick(
          Object.fromEntries(keys.map((k) => [k, r.bool(g[k], `${p}.${k}`)])),
        )
      : undefined;
  const card = group('card', (g, p) => ({
    style: r.oneOf(g.style, CARD_STYLES, `${p}.style`),
    aspect: r.oneOf(g.aspect, ASPECTS, `${p}.aspect`),
    fit: r.oneOf(g.fit, FITS, `${p}.fit`),
    hover: r.oneOf(g.hover, HOVERS, `${p}.hover`),
    title: r.oneOf(g.title, TITLE_PLACEMENT, `${p}.title`),
    price: r.oneOf(g.price, PRICE_PLACEMENT, `${p}.price`),
    show: showGroup(g.show, Object.keys(ALL_ON), `${p}.show`),
  }));
  if (card) out.card = card as DesignSettings['card'];
  const productPage = group('product_page', (g, p) => ({
    gallery: r.oneOf(g.gallery, GALLERIES, `${p}.gallery`),
    info: r.oneOf(g.info, INFO_PLACEMENT, `${p}.info`),
    show: showGroup(
      g.show,
      ['related', 'reviews', 'delivery_info'],
      `${p}.show`,
    ),
  }));
  if (productPage)
    out.product_page = productPage as DesignSettings['product_page'];
  const servicePage = group('service_page', (g, p) => ({
    gallery: r.oneOf(g.gallery, GALLERIES, `${p}.gallery`),
    show: showGroup(g.show, ['provider', 'related'], `${p}.show`),
  }));
  if (servicePage)
    out.service_page = servicePage as DesignSettings['service_page'];

  if (isObj(v.brand)) {
    out.brand = {
      name_display:
        r.oneOf(v.brand.name_display, NAME_DISPLAY, 'brand.name_display') ??
        base.brand.name_display,
      favicon: r.image(v.brand.favicon, 'brand.favicon') ?? null,
    };
  }

  if (v.homepage !== undefined && v.homepage !== null) {
    const blocks = isObj(v.homepage) ? v.homepage.blocks : undefined;
    if (!Array.isArray(blocks))
      r.fail('homepage.blocks', 'Must be a list of sections.');
    else if (blocks.length > LIMITS.blocks)
      r.fail('homepage.blocks', `Use up to ${LIMITS.blocks} sections.`);
    else {
      const seen = new Set<string>();
      out.homepage = {
        blocks: blocks
          .map((b, i) => readBlock(r, b, i, seen))
          .filter((b): b is Block => !!b),
      };
    }
  }

  if (isObj(v.footer)) {
    const links = v.footer.links ?? [];
    const footer: DesignSettings['footer'] = {
      about:
        r.text(v.footer.about, LIMITS.footer_about, 'footer.about') ?? null,
      show_social: r.bool(v.footer.show_social, 'footer.show_social') ?? true,
      show_contact:
        r.bool(v.footer.show_contact, 'footer.show_contact') ?? true,
      links: [],
    };
    if (!Array.isArray(links) || links.length > LIMITS.footer_links)
      r.fail('footer.links', `Add up to ${LIMITS.footer_links} links.`);
    else
      links.forEach((l, j) => {
        const p = `footer.links[${j}]`;
        if (!isObj(l)) return r.fail(p, 'Must be a link.');
        const label = r.text(l.label, LIMITS.link_label, `${p}.label`);
        const target = r.oneOf(
          l.target,
          TARGETS.filter((t) => t !== 'collection'),
          `${p}.target`,
        );
        if (label && target) footer.links.push({ label, target });
        else r.fail(p, 'A link needs a label and where it goes.');
      });
    out.footer = footer;
  }

  if (isObj(v.social)) {
    const social: DesignSettings['social'] = {};
    for (const k of SOCIAL_KEYS) {
      const h = r.text(v.social[k], LIMITS.social_handle, `social.${k}`);
      if (!h) continue;
      const clean = socialHandle(k, h);
      if (clean) social[k] = clean;
      else
        r.fail(
          `social.${k}`,
          k === 'whatsapp'
            ? 'Use a phone number with country code, e.g. +2348012345678.'
            : 'Use your handle, e.g. @yourshop.',
        );
    }
    out.social = social;
  }

  if (isObj(v.seo)) {
    out.seo = {
      title: r.text(v.seo.title, LIMITS.seo_title, 'seo.title') ?? null,
      description:
        r.text(v.seo.description, LIMITS.seo_description, 'seo.description') ??
        null,
      share_image: r.image(v.seo.share_image, 'seo.share_image') ?? null,
    };
  }

  // Readability is checked on the colours the shop will actually show
  const finalColors = {
    ...PRESETS[preset].tokens.colors,
    ...(out.colors ?? {}),
  } as Colors;
  r.problems.push(...contrastProblems(finalColors));

  return { settings: out, problems: r.problems };
}

/**
 * A social handle as the platform links it: the bare handle (letters, digits,
 * dot, underscore, dash) or, for WhatsApp, digits with an optional "+".
 * Full profile URLs on the right site are reduced to the handle.
 */
export function socialHandle(
  network: (typeof SOCIAL_KEYS)[number],
  raw: string,
): string | null {
  let h = raw.trim();
  if (network === 'whatsapp') {
    const digits = h.replace(/[\s()-]/g, '');
    return /^\+?[0-9]{8,15}$/.test(digits) ? digits : null;
  }
  const hosts: Record<string, string[]> = {
    instagram: ['instagram.com'],
    tiktok: ['tiktok.com'],
    x: ['x.com', 'twitter.com'],
    facebook: ['facebook.com', 'fb.com'],
    youtube: ['youtube.com'],
  };
  const url = h.match(/^(?:https?:\/\/)?(?:www\.|m\.)?([a-z.]+)\/(.+)$/i);
  if (url) {
    if (!hosts[network].includes(url[1].toLowerCase())) return null;
    h = url[2].split(/[/?#]/)[0];
  }
  h = h.replace(/^@/, '');
  return /^[A-Za-z0-9._-]{1,60}$/.test(h) ? h : null;
}

// ---------------------------------------------------------------------------
// Resolving: settings → everything the storefront needs
// ---------------------------------------------------------------------------

function merge<T>(base: T, over: unknown): T {
  if (!isObj(over) || !isObj(base))
    return over === undefined ? base : (over as T);
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over))
    if (v !== undefined) out[k] = merge(out[k], v);
  return out as T;
}

/** The full design: preset tokens with the vendor's overrides, derived colours, blocks. */
export function resolveDesign(settings: DesignSettings): ResolvedDesign {
  const preset = PRESETS[settings.preset] ?? PRESETS[DEFAULT_PRESET];
  const tokens = merge<Tokens>(structuredClone(preset.tokens) as Tokens, {
    colors: settings.colors,
    typography: settings.typography,
    shape: settings.shape,
    header: settings.header,
    card: settings.card,
    product_page: settings.product_page,
    service_page: settings.service_page,
  });
  const c = tokens.colors;
  return {
    schema_version: DESIGN_SCHEMA_VERSION,
    preset: settings.preset,
    ...tokens,
    derived: {
      on_primary: onColor(c.primary),
      primary_ink: readableOn(c.primary, c.background),
      line: mix(c.background, c.text, 0.12),
      surface_muted: mix(c.surface, c.text, 0.04),
    },
    brand: settings.brand,
    homepage: {
      blocks: settings.homepage?.blocks ?? structuredClone(preset.blocks),
    },
    footer: settings.footer,
    social: settings.social,
    seo: settings.seo,
  };
}

/**
 * Switching preset: the look resets to the new preset; the vendor's content
 * stays (logo, favicon, homepage sections and their text and images, footer,
 * social links, SEO). A business that never changed its homepage follows the
 * new preset's homepage; one that did keeps its own sections.
 */
export function applyPreset(
  settings: DesignSettings,
  preset: PresetId,
): DesignSettings {
  const {
    colors: _c,
    typography: _t,
    shape: _s,
    header: _h,
    card: _k,
    product_page: _p,
    service_page: _v,
    ...content
  } = settings;
  void [_c, _t, _s, _h, _k, _p, _v];
  return { ...content, preset };
}

/** Every image a design uses (to check they belong to the business). */
export function designImages(settings: DesignSettings): string[] {
  const out = [
    settings.brand.favicon,
    settings.seo.share_image,
    ...(settings.homepage?.blocks ?? []).map((b) => b.image),
  ];
  return [...new Set(out.filter((x): x is string => !!x))];
}

/** What Shop Admin needs to build the editor: options, limits, presets. */
export function designCatalogue() {
  return {
    schema_version: DESIGN_SCHEMA_VERSION,
    fonts: FONT_IDS.map((id) => ({ id, ...FONTS[id] })),
    presets: PRESET_IDS.map((id) => ({
      id,
      label: PRESETS[id].label,
      description: PRESETS[id].description,
      design: resolveDesign({ ...defaultSettings(), preset: id }),
    })),
    blocks: BLOCK_TYPES.map((type) => ({
      type,
      label: BLOCKS[type].label,
      variants: BLOCKS[type].variants,
      fields: BLOCKS[type].fields,
    })),
    options: {
      scale: SCALES,
      button: BUTTON_SHAPES,
      button_style: BUTTON_STYLES,
      card_radius: CARD_RADII,
      border: BORDERS,
      shadow: SHADOWS,
      header_layout: HEADER_LAYOUTS,
      name_display: NAME_DISPLAY,
      card_style: CARD_STYLES,
      aspect: ASPECTS,
      fit: FITS,
      hover: HOVERS,
      title: TITLE_PLACEMENT,
      price: PRICE_PLACEMENT,
      gallery: GALLERIES,
      info: INFO_PLACEMENT,
      show_on: SHOW_ON,
      targets: TARGETS,
      social: SOCIAL_KEYS,
    },
    limits: LIMITS,
    default_settings: defaultSettings(),
  };
}
