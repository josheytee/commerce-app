import * as fs from 'fs';
import * as path from 'path';
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { login, makeProduct } from './fixtures';

// Smallest valid PNG (1x1).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('image uploads', () => {
  let t: TestApp;
  let shop: Awaited<ReturnType<typeof makeProduct>>;
  let token: string;

  beforeAll(async () => {
    t = await startTestApp();
    shop = await makeProduct(t.sequelize);
    token = await login(t.app, shop.owner.email);
  });
  afterAll(async () => t?.close());

  const upload = (name: string, body: Buffer, contentType: string) =>
    request(t.app.getHttpServer())
      .post(`/api/vendors/${shop.vendor.id}/logo`)
      .set('Authorization', `Bearer ${token}`)
      .attach('logo', body, { filename: name, contentType });

  it('stores a real image under a server-chosen name and type', async () => {
    const res = await upload('photo.html', PNG, 'text/html');
    expect(res.status).toBeLessThan(300);
    const media = await (t.sequelize.models as any).MediaModel.findOne({
      where: { entity_id: shop.vendor.id },
      order: [['id', 'DESC']],
    });
    expect(media.mime_type).toBe('image/png');
    expect(media.key).toMatch(/\.png$/);
    expect(fs.existsSync(path.join(process.env.MEDIA_LOCAL_DIR!, media.key))).toBe(true);
  });

  it('serves an upload from the folder it was saved to', async () => {
    const res = await upload('logo.png', PNG, 'image/png');
    expect(res.status).toBeLessThan(300);
    const media = await (t.sequelize.models as any).MediaModel.findOne({
      where: { entity_id: shop.vendor.id },
      order: [['id', 'DESC']],
    });
    const served = await request(t.app.getHttpServer()).get(`/uploads/${media.key}`);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toMatch(/image\/png/);
  });

  it('rejects HTML disguised as an image', async () => {
    const res = await upload('logo.png', Buffer.from('<html><script>alert(1)</script></html>'), 'image/png');
    expect(res.status).toBe(400);
  });

  it('stops oversized uploads', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]);
    const res = await upload('big.png', big, 'image/png');
    expect(res.status).toBe(413);
  });
});
