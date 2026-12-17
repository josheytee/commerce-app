import { esc, naira, render, TEMPLATES } from './templates';

describe('email templates', () => {
  it('escapes every value in HTML', () => {
    const r = render('order.cancelled', {
      name: '<script>alert(1)</script>',
      order_reference: 'ORD-1',
      store_name: 'Tom & "Jerry"',
      reason: "it's <b>bold</b>",
      refund_due: 0,
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toContain('<b>bold');
    expect(r.html).toContain('Tom &amp; &quot;Jerry&quot;');
    expect(r.text).toContain('<script>'); // plain text is not HTML
  });

  it('only links http(s) URLs', () => {
    const bad = render('auth.password_reset', { name: 'A', minutes: 30, url: 'javascript:alert(1)' });
    expect(bad.html).not.toContain('javascript:');
    const good = render('auth.password_reset', { name: 'A', minutes: 30, url: 'https://shop.example/reset?token=abc' });
    expect(good.html).toContain('href="https://shop.example/reset?token=abc"');
    expect(good.text).toContain('https://shop.example/reset?token=abc');
  });

  it('formats naira and rejects unknown templates', () => {
    expect(naira(1234.5)).toBe('₦1,234.50');
    expect(esc(null)).toBe('');
    expect(() => render('nope', {})).toThrow('Unknown email template');
  });

  it('renders every template with empty data', () => {
    for (const name of Object.keys(TEMPLATES)) {
      const r = render(name, {});
      expect(r.subject).toBeTruthy();
      expect(r.html).toContain('</html>');
    }
  });
});
