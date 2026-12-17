import * as request from 'supertest';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, PASSWORD } from './fixtures';

describe('password reset', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;
  const m = () => t.sequelize.models as any;

  beforeAll(async () => {
    process.env.PASSWORD_RESET_URL = 'https://shop.example/reset-password';
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => {
    delete process.env.PASSWORD_RESET_URL;
    await t?.close();
  });

  const forgot = (email: string) => http().post('/api/v1/auth/password/forgot').send({ email });
  const reset = (token: string, password: string) =>
    http().post('/api/v1/auth/password/reset').send({ token, password });
  async function linkFor(email: string): Promise<string> {
    await t.app.get(NotificationService).sweep();
    const mail = t.mail.to(email).filter((x) => x.subject.startsWith('Reset your password')).at(-1);
    expect(mail).toBeDefined();
    const match = mail!.text.match(/https:\/\/shop\.example\/reset-password\?token=([A-Za-z0-9_-]+)/);
    expect(match).toBeTruthy();
    return match![1];
  }

  it('answers the same for known and unknown emails', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const a = await forgot(user.email);
    const b = await forgot('nobody-here@example.test');
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body.data).toEqual(b.body.data);
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to('nobody-here@example.test')).toHaveLength(0);
    expect(t.mail.to(user.email)).toHaveLength(1);
  });

  it('resets once, signs out everywhere, and stores only a hash', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const oldToken = await login(t.app, user.email);
    await forgot(user.email);
    const secret = await linkFor(user.email);

    const row = await m().PasswordResetModel.findOne({ where: { user_id: user.id } });
    expect(row.token).not.toBe(secret);
    expect(row.token).toMatch(/^[0-9a-f]{64}$/);

    expect((await reset(secret, 'short')).status).toBe(400);
    const ok = await reset(secret, 'A-brand-new-passphrase');
    expect(ok.status).toBe(200);

    // Old password and old sessions no longer work; the new password does.
    expect((await http().get('/api/v1/auth/profile').set('Authorization', `Bearer ${oldToken}`)).status).toBe(401);
    expect((await http().post('/api/auth/login').send({ email: user.email, password: PASSWORD })).status).toBe(401);
    expect((await http().post('/api/auth/login').send({ email: user.email, password: 'A-brand-new-passphrase' })).status).toBe(200);

    // The link works once.
    expect((await reset(secret, 'Another-passphrase-1')).status).toBe(400);
    expect(await m().AuditLogModel.count({ where: { action: 'user.password_reset', entity_id: user.id } })).toBe(1);
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(user.email).map((x) => x.subject)).toContainEqual(expect.stringContaining('Your password was changed'));
  });

  it('expires links, keeps only the newest, and limits emails to one a minute', async () => {
    const { user } = await makeCustomer(t.sequelize);
    await forgot(user.email);
    const first = await linkFor(user.email);

    // Asking again within a minute sends nothing new.
    await forgot(user.email);
    await t.app.get(NotificationService).sweep();
    expect(t.mail.to(user.email)).toHaveLength(1);

    // After a minute a new link replaces the first.
    await m().PasswordResetModel.update({ created_at: new Date(Date.now() - 120_000) }, { where: { user_id: user.id } });
    await forgot(user.email);
    const second = await linkFor(user.email);
    expect(second).not.toBe(first);
    expect((await reset(first, 'A-brand-new-passphrase')).status).toBe(400);

    await m().PasswordResetModel.update({ expires_at: new Date(Date.now() - 1000) }, { where: { user_id: user.id } });
    expect((await reset(second, 'A-brand-new-passphrase')).status).toBe(400);
  });

  it('rejects malformed tokens', async () => {
    expect((await reset('../../etc', 'A-brand-new-passphrase')).status).toBe(400);
    expect((await reset('x'.repeat(43), 'A-brand-new-passphrase')).status).toBe(400);
  });
});
