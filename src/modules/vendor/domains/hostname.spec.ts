import {
  hostFromOrigin,
  isApex,
  normaliseHostname,
  reservedHosts,
  txtHasToken,
  verifyRecordName,
  verifyRecordValue,
} from './hostname';

const ok = (input: string, env = {}) => {
  const r = normaliseHostname(input, env);
  if (!r.ok) throw new Error(`expected ok for ${input}: ${r.reason}`);
  return r.hostname;
};
const no = (input: unknown, env = {}) => {
  const r = normaliseHostname(input, env);
  if (r.ok) throw new Error(`expected refusal for ${String(input)}`);
  return r.reason;
};

describe('custom domain hostnames', () => {
  it('cleans what vendors type', () => {
    expect(ok('Shop.Example.co')).toBe('shop.example.co');
    expect(ok(' https://shop.mybrand.ng/products?x=1 ')).toBe(
      'shop.mybrand.ng',
    );
    expect(ok('mybrand.com.ng.')).toBe('mybrand.com.ng');
    expect(ok('www.mybrand.store:443')).toBe('www.mybrand.store');
    expect(ok('bücher.de')).toBe('xn--bcher-kva.de');
  });

  it('refuses what cannot be a shop domain', () => {
    expect(no('')).toMatch(/Enter a domain/);
    expect(no(42)).toMatch(/Enter a domain/);
    expect(no('localhost')).toMatch(/full domain|can't be connected/);
    expect(no('192.168.0.1')).toMatch(/IP addresses/);
    expect(no('[::1]')).toMatch(/IP addresses/);
    expect(no('*.mybrand.com')).toMatch(/Wildcard/);
    expect(no('user@mybrand.com')).toMatch(/only the domain/);
    expect(no('-bad.com')).toMatch(/not a valid/);
    expect(no('bad_label.com')).toMatch(/not a valid/);
    expect(no('mybrand.c0m')).toMatch(/not a valid/);
    expect(no(`${'a'.repeat(64)}.com`)).toMatch(/not a valid/);
    expect(no('printer.local')).toMatch(/public domain/);
    expect(no('_ojalanta.mybrand.com')).toMatch(/not a valid/);
  });

  it("refuses the platform's and hosting providers' domains", () => {
    expect(no('ojalanta.com')).toMatch(/can't be connected/);
    expect(no('evil.ojalanta.com')).toMatch(/ojalanta\.com/);
    expect(no('myshop.vercel.app')).toMatch(/vercel\.app/);
    expect(no('api.onrender.com')).toMatch(/onrender\.com/);
    expect(
      no('shop.staging-ojalanta.dev', {
        PLATFORM_HOSTS: 'staging-ojalanta.dev',
      }),
    ).toMatch(/staging-ojalanta/);
    expect(reservedHosts({ PLATFORM_HOSTS: '*.foo.com, bar.com' })).toEqual(
      expect.arrayContaining(['foo.com', 'bar.com', 'ojalanta.com']),
    );
    // Not a suffix match on a partial label
    expect(ok('notojalanta.com')).toBe('notojalanta.com');
  });

  it('checks the ownership record', () => {
    expect(verifyRecordName('shop.mybrand.com')).toBe(
      '_ojalanta.shop.mybrand.com',
    );
    expect(verifyRecordValue('abc')).toBe('ojalanta-verify=abc');
    expect(
      txtHasToken([['v=spf1 -all'], ['ojalanta-verify=', 'abc']], 'abc'),
    ).toBe(true);
    expect(txtHasToken([['ojalanta-verify=abcd']], 'abc')).toBe(false);
    expect(txtHasToken([], 'abc')).toBe(false);
  });

  it('tells apex domains from subdomains', () => {
    expect(isApex('mybrand.com')).toBe(true);
    expect(isApex('mybrand.com.ng')).toBe(true);
    expect(isApex('shop.mybrand.com')).toBe(false);
    expect(isApex('shop.mybrand.com.ng')).toBe(false);
    expect(isApex('www.mybrand.co.uk')).toBe(false);
  });

  it('reads hosts from Origin headers', () => {
    expect(hostFromOrigin('https://Shop.MyBrand.com')).toBe('shop.mybrand.com');
    expect(hostFromOrigin('https://shop.mybrand.com:8443')).toBe(
      'shop.mybrand.com',
    );
    expect(hostFromOrigin('nonsense')).toBeNull();
    expect(hostFromOrigin(undefined)).toBeNull();
  });
});
