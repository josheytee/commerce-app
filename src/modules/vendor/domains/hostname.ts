import { domainToASCII } from 'node:url';

/**
 * Custom shop domains: which hostnames a business may connect, and how they
 * are written down. Pure (no I/O) so the rules are easy to test.
 *
 * A hostname is stored lowercase, ASCII (international names as punycode),
 * without scheme, port, path or trailing dot.
 */

export const VERIFY_LABEL = '_ojalanta';
export const VERIFY_PREFIX = 'ojalanta-verify=';
export const MAX_DOMAINS_PER_VENDOR = 5;
/** How long a new domain is re-checked before it is marked failed. */
export const CHECK_WINDOW_HOURS = 72;

/**
 * Hosts no business may claim: the platform's own (PLATFORM_HOSTS,
 * comma-separated; each also covers its subdomains) and the hosting
 * providers' shared domains.
 */
const ALWAYS_RESERVED = [
  'ojalanta.com',
  'vercel.app',
  'vercel.com',
  'onrender.com',
  'render.com',
  'netlify.app',
  'herokuapp.com',
  'github.io',
  'localhost',
  'example.com',
  'example.net',
  'example.org',
];

export function reservedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const extra = (env.PLATFORM_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase().replace(/^\*\./, ''))
    .filter(Boolean);
  return [...new Set([...ALWAYS_RESERVED, ...extra])];
}

export interface HostnameResult {
  ok: boolean;
  hostname?: string;
  reason?: string;
}

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Cleans what a vendor typed ("https://Shop.Example.com/", "shop.example.com:443") into a hostname, or says why not. */
export function normaliseHostname(
  input: unknown,
  env: NodeJS.ProcessEnv = process.env,
): HostnameResult {
  if (typeof input !== 'string' || !input.trim())
    return { ok: false, reason: 'Enter a domain, like shop.example.com.' };
  let raw = input.trim().toLowerCase();
  if (raw.length > 300)
    return { ok: false, reason: 'That domain is too long.' };
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  raw = raw.split(/[/?#]/)[0] ?? '';
  if (raw.includes('@'))
    return {
      ok: false,
      reason: 'Enter only the domain, like shop.example.com.',
    };
  if (raw.startsWith('[') || raw.split(':').length > 2)
    return {
      ok: false,
      reason: 'IP addresses cannot be used; use a domain name.',
    };
  raw = raw.replace(/:\d+$/, '').replace(/\.$/, '');
  if (raw.startsWith('*'))
    return {
      ok: false,
      reason:
        'Wildcard domains are not supported; add each address on its own.',
    };

  const ascii = domainToASCII(raw);
  if (!ascii) return { ok: false, reason: 'That is not a valid domain name.' };
  if (IPV4.test(ascii))
    return {
      ok: false,
      reason: 'IP addresses cannot be used; use a domain name.',
    };
  if (ascii.length > 253)
    return { ok: false, reason: 'That domain is too long.' };
  const labels = ascii.split('.');
  if (labels.length < 2)
    return {
      ok: false,
      reason: 'Enter the full domain, like shop.example.com.',
    };
  if (!labels.every((l) => LABEL.test(l)))
    return { ok: false, reason: 'That is not a valid domain name.' };
  const tld = labels[labels.length - 1]!;
  if (!/^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld))
    return { ok: false, reason: 'That is not a valid domain name.' };
  if (labels[0] === VERIFY_LABEL)
    return { ok: false, reason: 'That is not a valid domain name.' };

  const reserved = reservedHosts(env).find(
    (r) => ascii === r || ascii.endsWith(`.${r}`),
  );
  if (reserved)
    return {
      ok: false,
      reason: `Addresses on ${reserved} can't be connected. Use a domain you own.`,
    };
  if (
    /\.(local|localhost|internal|test|invalid|example|onion|lan|home|corp)$/.test(
      ascii,
    )
  ) {
    return { ok: false, reason: 'Use a public domain you own.' };
  }
  return { ok: true, hostname: ascii };
}

/** The TXT record name that proves ownership: _ojalanta.<hostname>. */
export const verifyRecordName = (hostname: string) =>
  `${VERIFY_LABEL}.${hostname}`;
export const verifyRecordValue = (token: string) => `${VERIFY_PREFIX}${token}`;

/** Does a TXT lookup (each record a list of chunks) contain this token? */
export function txtHasToken(records: string[][], token: string): boolean {
  const want = verifyRecordValue(token);
  return records.some((chunks) => chunks.join('').trim() === want);
}

/**
 * Apex (example.com, example.com.ng) or subdomain (shop.example.com)? Apex
 * domains need A records; subdomains a CNAME. Two-part country suffixes
 * common for our sellers are known; anything else counts the labels.
 */
const TWO_PART_SUFFIXES = new Set([
  'com.ng',
  'org.ng',
  'net.ng',
  'gov.ng',
  'edu.ng',
  'name.ng',
  'mobi.ng',
  'sch.ng',
  'co.uk',
  'org.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'co.za',
  'org.za',
  'co.ke',
  'or.ke',
  'com.gh',
  'org.gh',
  'co.ug',
  'co.tz',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'com.br',
  'co.in',
  'co.jp',
]);
export function isApex(hostname: string): boolean {
  const labels = hostname.split('.');
  const suffix = labels.slice(-2).join('.');
  return labels.length === (TWO_PART_SUFFIXES.has(suffix) ? 3 : 2);
}

/** The https origin a browser sends from this hostname. */
export const originOf = (hostname: string) => `https://${hostname}`;

/** Hostname from an Origin header or URL, lowercase, or null. */
export function hostFromOrigin(
  origin: string | undefined | null,
): string | null {
  if (!origin) return null;
  try {
    const u = new URL(origin);
    return u.hostname.toLowerCase().replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}
