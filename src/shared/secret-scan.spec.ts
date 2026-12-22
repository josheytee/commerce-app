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
    ['secret-literal', fake('  pass', "word: '", 'Hunter2-Prod', "',")],
    ['secret-literal', fake('const db = { user: "app", pass', 'word: "', 'x9Kq!7mZ', '" };')],
    ['secret-literal', fake('  "client_sec', 'ret": "', 'a1b2c3d4e5f6', '",')],
    ['secret-literal', fake('const apiKey = `', 'sk-9f8e7d6c5b4a', '`;')],
    ['secret-literal', fake('webhookSec', "ret: '", 'f3a9c1d2e4b5', "'")],
    ['jwt', fake('ey', 'JhbGciOiJIUzI1NiJ9', '.ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')],
    ['jwt', fake('SUPABASE_KEY=ey', 'JhbGciOiJIUzI1NiJ9', '.ey', 'JyZWYiOiJhYmMiLCJyb2xlIjoiYW5vbiJ9', '.', 'abcdefghijklmnop')],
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
    "password: 'Password',",
    "password: 'new-password',",
    "secret: 'Password is required',",
    "password: '<choose one>',",
    "password: '${PASSWORD}',",
    "password: 'your-password-123',",
    "password: '********',",
    "password: '1234',",
    "{ name: 'reset-password', path: 'auth.password_reset' }",
    "const token = req.headers.authorization;",
    'eyJ alone or eyJabc.def is not a token',
  ])('lets through %s', (line) => {
    expect(scanLine(line)).toEqual([]);
  });

  it('lets throwaway passwords through in test files only', () => {
    const line = fake("export const PASS", "WORD = '", 'Correct-Horse-9', "';");
    expect(scanLine(line, 'test/integration/fixtures.ts')).toEqual([]);
    expect(scanLine(line, 'src/auth/auth.service.spec.ts')).toEqual([]);
    expect(scanLine(line, 'src/infrastructure/database/seeders/users.js')).toContain('secret-literal');
    expect(scanLine(line)).toContain('secret-literal');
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
