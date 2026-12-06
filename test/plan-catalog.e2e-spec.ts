import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MikroORM } from '@mikro-orm/postgresql';
import { RequestContext } from '@mikro-orm/core';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { PlanCatalogService } from '../src/plans/plan-catalog.service.js';
import { PlanService } from '../src/distributors/plan.service.js';

/**
 * Plan catalog against a real database: only admins edit it, every edit is validated and audited,
 * the app sees the change at once, plans that are off cannot be bought, and running plans keep
 * what they were bought with. Run with a scratch database: E2E_DATABASE_URL=postgres://... npm run test:e2e
 */
const DB = process.env.E2E_DATABASE_URL;

describe.skipIf(!DB)('plan catalog (admin panel → app)', () => {
  let app: INestApplication;
  let orm: MikroORM;
  const dairy = { uid: randomUUID(), did: randomUUID(), token: '' };
  const adminUid = randomUUID();
  let adminToken = '';
  let savedConfig: unknown = null;

  const sql = (q: string, p: unknown[] = []) =>
    orm.em.getConnection().execute(q, p);
  const http = () => request(app.getHttpServer());
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = DB;
    process.env.APP_ENV = 'production';
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    orm = app.get(MikroORM);
    const jwt = app.get(JwtService);
    // Put the catalog back afterwards: tests change prices and switch plans off.
    savedConfig =
      (await sql('SELECT config FROM plan_catalog WHERE id = 1'))[0]?.config ??
      null;
    await sql('DELETE FROM plan_catalog WHERE id = 1');
    await app.get(PlanCatalogService).reload(); // seeds the launch catalog
    await sql(
      `INSERT INTO users (uid, email, password_hash, role, name, phone_number) VALUES (?, ?, 'x', 'user', 'Catalog dairy', '9000000301')`,
      [dairy.uid, `catalog-${dairy.uid}@test`],
    );
    await sql(
      `INSERT INTO distributors (did, uid, dairy_name) VALUES (?, ?, 'Catalog Dairy')`,
      [dairy.did, dairy.uid],
    );
    // Signup makes this row with every distributor (a fresh trial).
    await sql(
      `INSERT INTO distributor_plans (did, trial_started_at, messages_left) VALUES (?, now(), 100)`,
      [dairy.did],
    );
    dairy.token = jwt.sign({ sub: dairy.uid, email: 'x', role: 'user' });
    await sql(
      `INSERT INTO users (uid, email, password_hash, role, name) VALUES (?, ?, 'x', 'admin', 'Catalog Admin')`,
      [adminUid, `catalog-admin-${adminUid}@test`],
    );
    adminToken = jwt.sign({ sub: adminUid, email: 'x', role: 'admin' });
  }, 60_000);

  afterAll(async () => {
    if (!orm) return;
    await sql('DELETE FROM plan_catalog_audit WHERE admin_uid = ?', [adminUid]);
    await sql('DELETE FROM admin_audit WHERE did = ?', [dairy.did]);
    if (savedConfig)
      await sql(
        'UPDATE plan_catalog SET config = CAST(? AS jsonb), updated_at = now() WHERE id = 1',
        [JSON.stringify(savedConfig)],
      );
    else await sql('DELETE FROM plan_catalog WHERE id = 1');
    await sql('DELETE FROM distributors WHERE did = ?', [dairy.did]);
    await sql('DELETE FROM users WHERE uid IN (?, ?)', [dairy.uid, adminUid]);
    await app.close();
  });

  it('only admins can read or change the catalog', async () => {
    await http().get('/admin/plans').set(as(dairy.token)).expect(403);
    await http()
      .patch('/admin/plans/starter')
      .set(as(dairy.token))
      .send({ price: 1 })
      .expect(403);
    await http().get('/admin/plans').expect(401);
    const res = await http()
      .get('/admin/plans')
      .set(as(adminToken))
      .expect(200);
    expect(res.body.catalog.plans.starter).toMatchObject({
      price: 99,
      customers: 100,
      messages: 100,
      active: true,
    });
    expect(res.body.catalog.costs.whatsappCost).toBe(0.15);
    expect(res.body.stats.tiers).toHaveProperty('custom');
  });

  it('the app gets the catalog without our costs', async () => {
    const res = await http().get('/api/plans').set(as(dairy.token)).expect(200);
    expect(res.body.plans.standard).toMatchObject({
      price: 199,
      popular: true,
    });
    expect(res.body.plans.custom).toMatchObject({
      pricePerCustomer: 1,
      discount: 1,
      minCustomers: 300,
    });
    expect(res.body.yearly.discountPercent).toBe(10);
    expect(res.body.topup).toMatchObject({
      pricePerMessage: 0.25,
      packs: [100, 500, 1000, 2000],
    });
    expect(res.body.costs).toBeUndefined();
    await http().get('/api/plans').expect(401);
  });

  it('a running plan keeps its price and messages when the admin changes the plan', async () => {
    await http()
      .patch(`/admin/distributors/${dairy.did}/plan`)
      .set(as(adminToken))
      .send({ tier: 'starter' })
      .expect(200);
    await http()
      .patch('/admin/plans/starter')
      .set(as(adminToken))
      .send({ price: 129, messages: 80, note: 'new prices from January' })
      .expect(200);
    const app1 = await http()
      .get('/api/plans')
      .set(as(dairy.token))
      .expect(200);
    expect(app1.body.plans.starter).toMatchObject({ price: 129, messages: 80 });
    const settings = await http()
      .get('/settings')
      .set(as(dairy.token))
      .expect(200);
    // Trial's 100 messages carry over, plus the plan's 100 (bought at ₹99).
    expect(settings.body.plan).toMatchObject({
      status: 'active',
      tier: 'starter',
      customers: 100,
      planMessages: 100,
      price: 99,
      left: 200,
    });
    // New purchases are priced from the catalog.
    const quote = await http()
      .post('/api/plan-quote')
      .set(as(dairy.token))
      .send({ tier: 'standard', periodMonths: 12 })
      .expect(200);
    expect(quote.body.periodPrice).toBe(2149);
  });

  it('every change is audited with the admin, before, after and note', async () => {
    const res = await http()
      .get('/admin/plans')
      .set(as(adminToken))
      .expect(200);
    const row = res.body.history.find(
      (h: any) => h.admin_uid === adminUid && h.section === 'starter',
    );
    expect(row).toMatchObject({
      admin_name: 'Catalog Admin',
      note: 'new prices from January',
    });
    expect(row.before).toMatchObject({ price: 99, messages: 100 });
    expect(row.after).toMatchObject({ price: 129, messages: 80 });
  });

  it('bad values are refused and change nothing', async () => {
    const res = await http()
      .patch('/admin/plans/starter')
      .set(as(adminToken))
      .send({ price: -5, colour: 'red' })
      .expect(400);
    expect(res.body.message).toMatch(/Unknown field: colour/);
    await http()
      .patch('/admin/plans/gold')
      .set(as(adminToken))
      .send({ price: 5 })
      .expect(400);
    await http()
      .patch('/admin/plans/topup')
      .set(as(adminToken))
      .send({ packs: [2] })
      .expect(400);
    const app1 = await http()
      .get('/api/plans')
      .set(as(dairy.token))
      .expect(200);
    expect(app1.body.plans.starter.price).toBe(129);
  });

  it('a plan switched off cannot be bought, and at least one plan stays on', async () => {
    await http()
      .patch('/admin/plans/standard')
      .set(as(adminToken))
      .send({ active: false })
      .expect(200);
    const res = await http()
      .post('/api/plan-quote')
      .set(as(dairy.token))
      .send({ tier: 'standard', periodMonths: 1 })
      .expect(400);
    expect(res.body.message).toMatch(/not offered/);
    await http()
      .patch('/admin/plans/starter')
      .set(as(adminToken))
      .send({ active: false })
      .expect(200);
    const last = await http()
      .patch('/admin/plans/custom')
      .set(as(adminToken))
      .send({ active: false })
      .expect(400);
    expect(last.body.message).toMatch(/At least one plan/);
    await http()
      .post('/api/plan-quote')
      .set(as(dairy.token))
      .send({ tier: 'custom', customers: 300 })
      .expect(200);
    await http()
      .patch('/admin/plans/standard')
      .set(as(adminToken))
      .send({ active: true })
      .expect(200);
    await http()
      .post('/api/plan-quote')
      .set(as(dairy.token))
      .send({ tier: 'standard', periodMonths: 1 })
      .expect(200);
  });

  it('extra messages: price, packs and the off switch reach the app and the order check', async () => {
    await http()
      .patch('/admin/plans/topup')
      .set(as(adminToken))
      .send({ pricePerMessage: 0.3, packs: [200, 1000] })
      .expect(200);
    const app1 = await http()
      .get('/api/plans')
      .set(as(dairy.token))
      .expect(200);
    expect(app1.body.topup).toMatchObject({
      pricePerMessage: 0.3,
      packs: [200, 1000],
    });
    const small = await http()
      .post('/api/create-topup-order')
      .set(as(dairy.token))
      .send({ messages: 100 })
      .expect(400);
    expect(small.body.message).toMatch(/from 200/);
    await http()
      .patch('/admin/plans/topup')
      .set(as(adminToken))
      .send({ active: false })
      .expect(200);
    const off = await http()
      .post('/api/create-topup-order')
      .set(as(dairy.token))
      .send({ messages: 200 })
      .expect(400);
    expect(off.body.message).toMatch(/not available/);
  });

  it('the dashboard counts WhatsApp messages sent this month, less refunds', async () => {
    const before = (
      await http().get('/admin/revenue').set(as(adminToken)).expect(200)
    ).body;
    const plans = app.get(PlanService);
    // Outside an HTTP request the service needs its own database context.
    await RequestContext.create(orm.em, async () => {
      await plans.consume(dairy.did, 'bill', 3);
      await plans.refund(dairy.did, 1); // one failed to send
    });
    const after = (
      await http().get('/admin/revenue').set(as(adminToken)).expect(200)
    ).body;
    expect(after.messagesThisMonth - before.messagesThisMonth).toBe(2);
    expect(
      after.whatsappCostThisMonth - before.whatsappCostThisMonth,
    ).toBeCloseTo(0.3);
    const row = (
      await sql(
        'SELECT sent_month, sent_month_count, messages_used FROM distributor_plans WHERE did = ?',
        [dairy.did],
      )
    )[0];
    expect(row).toMatchObject({ sent_month_count: 2, messages_used: 2 });
    expect(row.sent_month).toMatch(/^\d{4}-\d{2}$/);
  });
});
