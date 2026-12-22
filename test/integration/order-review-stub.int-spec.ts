/**
 * Reviews are not built (V1 sprint WF-12): the endpoint says so (501)
 * instead of answering "Review added" without saving anything.
 */
import * as request from 'supertest';
import { startTestApp, TestApp } from './app';
import { deliver, login, makeCustomer, paidOrder } from './fixtures';

describe('order item review endpoint', () => {
  let t: TestApp;
  let http: () => request.SuperTest<request.Test>;

  beforeAll(async () => {
    t = await startTestApp();
    http = () => request(t.app.getHttpServer()) as any;
  });
  afterAll(async () => t?.close());

  it('answers 501 Not Implemented and saves nothing; 404 for orders that are not yours', async () => {
    const { order, buyer, orders } = await paidOrder(t);
    await deliver(orders, order.id);
    const item = await (t.sequelize.models as any).OrderItemModel.findOne({ where: { order_id: order.id } });
    const reviewsBefore = await (t.sequelize.models as any).ReviewModel.count();
    const url = `/api/v1/orders/${order.id}/items/${item.id}/review`;
    const body = { rating: 5, title: 'Great', content: 'Lovely fabric, fits well' };

    const res = await http().post(url).set('Authorization', `Bearer ${await login(t.app, buyer.user.email)}`).send(body);
    expect(res.status).toBe(501);
    expect(res.body.message).toMatch(/not available yet/);
    expect(await (t.sequelize.models as any).ReviewModel.count()).toBe(reviewsBefore);

    const stranger = await makeCustomer(t.sequelize);
    const other = await http().post(url).set('Authorization', `Bearer ${await login(t.app, stranger.user.email)}`).send(body);
    expect(other.status).toBe(404);
  });
});
