import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeCustomer, PASSWORD } from './fixtures';

describe('authentication', () => {
  let t: TestApp;
  const http = () => request(t.app.getHttpServer());

  beforeAll(async () => {
    t = await startTestApp();
  });
  afterAll(async () => t?.close());

  const loginBody = async (email: string, password = PASSWORD) =>
    http().post('/api/auth/login').send({ email, password });

  it('storefront sign-up (name, email, password) creates a customer and logs in', async () => {
    const res = await http()
      .post('/api/auth/register')
      .send({ name: 'Ada Lovelace', email: 'ada@example.test', password: 'a-long-password', role: 'admin' });
    expect(res.status).toBe(201);
    const { access_token, refresh_token, user } = res.body.data;
    expect(access_token).toMatch(/^oat_/);
    expect(refresh_token).toMatch(/^ort_/);
    expect(user).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace', username: 'ada' });
    expect(JSON.stringify(res.body)).not.toContain('password_hash');

    const profile = await http().get('/api/auth/profile/customer').set('Authorization', `Bearer ${access_token}`);
    expect(profile.status).toBe(200);
    expect(profile.body.data.id).toBeDefined();

    const again = await http()
      .post('/api/auth/register')
      .send({ name: 'Ada Again', email: 'ada@example.test', password: 'a-long-password' });
    expect(again.status).toBe(409);
  });

  it('rejects a wrong password and an unknown email the same way', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const wrong = await loginBody(user.email, 'not-the-password');
    const unknown = await loginBody('nobody@example.test', 'whatever-password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('stores only token hashes', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    const [rows] = await t.sequelize.query(
      `SELECT token, token_hash, refresh_token_hash FROM sessions WHERE user_id = ${user.id}`,
    );
    const row: any = (rows as any[])[0];
    expect(row.token).toBeNull();
    expect(row.token_hash).toHaveLength(64);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('logout revokes the token everywhere it is checked, including customer order routes', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    const auth = { Authorization: `Bearer ${token}` };
    expect((await http().get('/api/orders').set(auth)).status).toBe(200);

    expect((await http().post('/api/auth/logout').set(auth)).status).toBe(200);
    expect((await http().get('/api/auth/profile').set(auth)).status).toBe(401);
    expect((await http().get('/api/orders').set(auth)).status).toBe(401);
  });

  it('refresh rotates the pair; reusing an old refresh token ends the session', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const first = (await loginBody(user.email)).body.data;

    const second = await http().post('/api/auth/refresh').send({ refresh_token: first.refresh_token });
    expect(second.status).toBe(200);
    const pair = second.body.data;
    expect(pair.access_token).not.toBe(first.access_token);

    // The old access token no longer works; the new one does.
    expect((await http().get('/api/auth/profile').set('Authorization', `Bearer ${first.access_token}`)).status).toBe(401);
    expect((await http().get('/api/auth/profile').set('Authorization', `Bearer ${pair.access_token}`)).status).toBe(200);

    // Someone replays the first refresh token: the whole session is revoked.
    const replay = await http().post('/api/auth/refresh').send({ refresh_token: first.refresh_token });
    expect(replay.status).toBe(401);
    expect((await http().get('/api/auth/profile').set('Authorization', `Bearer ${pair.access_token}`)).status).toBe(401);
    expect((await http().post('/api/auth/refresh').send({ refresh_token: pair.refresh_token })).status).toBe(401);
  });

  it('logout-all ends every session of the user', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const a = await login(t.app, user.email);
    const b = await login(t.app, user.email);
    const res = await http().post('/api/auth/logout-all').set('Authorization', `Bearer ${a}`);
    expect(res.body.data.sessions).toBe(2);
    expect((await http().get('/api/auth/profile').set('Authorization', `Bearer ${b}`)).status).toBe(401);
  });

  it('an expired access token is refused', async () => {
    const { user } = await makeCustomer(t.sequelize);
    const token = await login(t.app, user.email);
    await t.sequelize.query(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = ${user.id}`);
    expect((await http().get('/api/auth/profile').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });
});
