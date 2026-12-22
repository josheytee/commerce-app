// eslint-disable-next-line @typescript-eslint/no-var-requires
const { scanLine, addedLines } = require('../../scripts/secret-scan.js');

// Fake values assembled at runtime, so this file holds no real-looking secret.
const fake = (...parts: string[]) => parts.join('');

describe('secret-scan', () => {
  it.each([
    ['flutterwave-secret-key', fake('FLWSECK', '_TEST-', 'a'.repeat(32), '-X')],
    ['database-url-with-password', fake('postgres', '://user:', 'hunter2pass', '@db.example.com:5432/app')],
    ['aws-access-key-id', fake('AKIA', 'ABCDEFGHIJKLMNOP')],
    ['private-key', fake('-----BEGIN RSA ', 'PRIVATE KEY-----')],
    ['secret-assignment', fake('FLUTTERWAVE_SECRET_', 'HASH=', 'f3a9c1d2e4b5')],
    ['secret-assignment', fake('DB_PASS', 'WORD="', 'S3cr3tValue', '"')],
  ])('catches %s', (rule, line) => {
    expect(scanLine(line)).toContain(rule);
  });

  it.each([
    'DB_PASSWORD=',
    'DB_PASSWORD=${DB_PASSWORD}',
    'FLUTTERWAVE_SECRET_KEY=<from the Flutterwave dashboard>',
    'JWT_SECRET=your-secret-here',
    'password: process.env.DB_PASSWORD,',
    "const url = `postgres://${user}:${pass}@${host}`;",
    fake('postgres', '://u:', 'longpassword', '@h/db  // secret-scan:allow docs example'),
  ])('lets through %s', (line) => {
    expect(scanLine(line)).toEqual([]);
  });

  it('reads added lines and their numbers from a diff', () => {
    const diff = ['+++ b/a.ts', '@@ -1,0 +5,2 @@', '+one', '+two', '+++ b/b.ts', '@@ -3 +3 @@', '-old', '+new'].join('\n');
    expect(addedLines(diff)).toEqual([
      { file: 'a.ts', line: 5, text: 'one' },
      { file: 'a.ts', line: 6, text: 'two' },
      { file: 'b.ts', line: 3, text: 'new' },
    ]);
  });
});
