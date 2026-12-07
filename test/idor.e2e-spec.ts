import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MikroORM } from '@mikro-orm/postgresql';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';

/**
 * Authorization against a real database: dairy A uses its own valid token on dairy B's ids
 * (customers, entries, payments, other items, message history) and must never read or change them.
 * Run with a scratch database: E2E_DATABASE_URL=postgres://... npm run test:e2e
 */
const DB = process.env.E2E_DATABASE_URL;

describe.skipIf(!DB)(
  'IDOR: one dairy cannot reach another dairy’s data',
  () => {
    let app: INestApplication;
    let orm: MikroORM;
    const A = { uid: randomUUID(), did: randomUUID(), token: '' };
    const B = { uid: randomUUID(), did: randomUUID(), token: '' };
    let adminToken = '';
    const adminUid = randomUUID();
    let bCustomer = '';
    let aCustomer = '';
    let bEntry = '';
    let bPayment = '';
    let bItem = '';
    const day = new Date().toISOString().slice(0, 10);
    const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];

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
      for (const [d, tag] of [
        [A, 'a'],
        [B, 'b'],
      ] as const) {
        await sql(
          `INSERT INTO users (uid, email, password_hash, role, name, phone_number) VALUES (?, ?, 'x', 'user', ?, ?)`,
          [
            d.uid,
            `idor-${tag}-${d.uid}@test`,
            `IDOR ${tag}`,
            tag === 'a' ? '9000000101' : '9000000102',
          ],
        );
        await sql(
          `INSERT INTO distributors (did, uid, dairy_name) VALUES (?, ?, ?)`,
          [d.did, d.uid, `IDOR Dairy ${tag}`],
        );
        // Signup makes this row with every distributor (a fresh trial).
        await sql(
          `INSERT INTO distributor_plans (did, trial_started_at, messages_left) VALUES (?, now(), 100)`,
          [d.did],
        );
        d.token = jwt.sign({ sub: d.uid, email: 'x', role: 'user' });
      }
      await sql(
        `INSERT INTO users (uid, email, password_hash, role, name) VALUES (?, ?, 'x', 'admin', 'IDOR admin')`,
        [adminUid, `idor-admin-${adminUid}@test`],
      );
      adminToken = jwt.sign({ sub: adminUid, email: 'x', role: 'admin' });

      const mk = async (t: string, name: string, phone: string) =>
        (
          await http()
            .post('/customers')
            .set(as(t))
            .send({
              name,
              liters: 1,
              price: 60,
              phoneNumber: phone,
              notificationChannel: 'whatsapp',
            })
            .expect(201)
        ).body;
      bCustomer = (await mk(B.token, 'B Customer', '9000000201')).id;
      aCustomer = (await mk(A.token, 'A Customer', '9000000202')).id;
      const entry = await http()
        .post(`/customers/${bCustomer}/entries`)
        .set(as(B.token))
        .send({ entryDate: day, liters: 2, price: 60 })
        .expect(201);
      bEntry = entry.body.id ?? entry.body.entry?.id;
      const pay = await http()
        .post(`/customers/${bCustomer}/payments`)
        .set(as(B.token))
        .send({ year, month, billAmount: 120, receivedAmount: 100 })
        .expect(201);
      bPayment = pay.body.id ?? pay.body.payment?.id;
      const item = await http()
        .post(`/customers/${bCustomer}/other-items`)
        .set(as(B.token))
        .send({ entryDate: day, name: 'Ghee', amount: 50 })
        .expect(201);
      bItem = item.body.id ?? item.body.item?.id;
      expect([bEntry, bPayment, bItem].every(Boolean)).toBe(true);
    }, 60_000);

    afterAll(async () => {
      if (!orm) return;
      for (const d of [A, B]) {
        for (const t of ['message_logs', 'milk_entries', 'payment_entries']) {
          await sql(
            `DELETE FROM ${t} WHERE cid IN (SELECT cid FROM customers WHERE did = ?)`,
            [d.did],
          ).catch(() => {});
        }
        await sql(`DELETE FROM other_items WHERE did = ?`, [d.did]).catch(
          () => {},
        );
        await sql(`DELETE FROM customers WHERE did = ?`, [d.did]).catch(
          () => {},
        );
        await sql(`DELETE FROM distributors WHERE did = ?`, [d.did]);
        await sql(`DELETE FROM users WHERE uid = ?`, [d.uid]);
      }
      await sql(`DELETE FROM users WHERE uid = ?`, [adminUid]);
      await app.close();
    });

    it('every customer route refuses another dairy’s ids', async () => {
      const attacks: [string, string, object?][] = [
        ['get', `/customers/${bCustomer}/entries?month=${day.slice(0, 7)}`],
        [
          'get',
          `/customers/${bCustomer}/bill-summary?month=${day.slice(0, 7)}`,
        ],
        ['get', `/customers/${bCustomer}/payments`],
        ['get', `/customers/${bCustomer}/payments?year=${year}&month=${month}`],
        ['patch', `/customers/${bCustomer}`, { name: 'Hacked' }],
        [
          'post',
          `/customers/${bCustomer}/entries`,
          { entryDate: day, liters: 9, price: 1 },
        ],
        [
          'post',
          `/customers/${bCustomer}/payments`,
          { year, month, billAmount: 1, receivedAmount: 1 },
        ],
        [
          'post',
          `/customers/${bCustomer}/other-items`,
          { entryDate: day, name: 'X', amount: 1 },
        ],
        ['delete', `/customers/${bCustomer}/entries/${bEntry}`],
        ['delete', `/customers/${aCustomer}/entries/${bEntry}`],
        ['delete', `/customers/${bCustomer}/other-items/${bItem}`],
        ['delete', `/customers/${aCustomer}/other-items/${bItem}`],
        [
          'delete',
          `/customers/${bCustomer}/payments?year=${year}&month=${month}`,
        ],
        ['post', `/customers/${bCustomer}/entries/notify`, {}],
        ['get', `/whatsapp/customers/${bCustomer}/history`],
        ['delete', `/customers/${bCustomer}`],
      ];
      for (const [method, url, body] of attacks) {
        const res = await (http() as any)
          [method](url)
          .set(as(A.token))
          .send(body ?? {});
        expect({ url: `${method} ${url}`, status: res.status }).toEqual({
          url: `${method} ${url}`,
          status: expect.toBeOneOf([400, 403, 404]),
        });
      }

      // B's data is untouched.
      const [c] = await sql('SELECT name FROM customers WHERE cid = ?', [
        bCustomer,
      ]);
      expect(c.name).toBe('B Customer');
      const [{ n }] = await sql(
        'SELECT count(*)::int AS n FROM milk_entries WHERE cid = ?',
        [bCustomer],
      );
      expect(n).toBe(1);
      const [p] = await sql(
        'SELECT received_amount FROM payment_entries WHERE cid = ?',
        [bCustomer],
      );
      expect(Number(p.received_amount)).toBe(100);
    });

    it('lists and searches only the caller’s own customers', async () => {
      const list = await http().get('/customers').set(as(A.token)).expect(200);
      const ids = (
        Array.isArray(list.body) ? list.body : (list.body.customers ?? [])
      ).map((c: { id: string }) => c.id);
      expect(ids).toContain(aCustomer);
      expect(ids).not.toContain(bCustomer);
      const search = await http()
        .get('/customers?search=B%20Customer')
        .set(as(A.token))
        .expect(200);
      expect(JSON.stringify(search.body)).not.toContain(bCustomer);
    });

    it('payment history is per dairy', async () => {
      await sql(
        `INSERT INTO plan_payments (order_id, did, amount, selection, status) VALUES (?, ?, 9900, '{"tier":"starter","periodMonths":1}', 'created')`,
        [`order_idor_${B.did.slice(0, 8)}`, B.did],
      );
      const res = await http()
        .get('/api/payments/history')
        .set(as(A.token))
        .expect(200);
      expect(res.body.items).toEqual([]);
      await sql('DELETE FROM plan_payments WHERE did = ?', [B.did]);
    });

    it('admin routes need the admin role; the live server refuses the test reset', async () => {
      for (const url of [
        '/admin/revenue',
        '/admin/plan-payments',
        `/admin/distributors/${B.did}/plan`,
        '/distributors',
        '/distributors/stats',
        '/whatsapp/debug',
        '/whatsapp/templates',
      ]) {
        expect({
          url,
          status: (await http().get(url).set(as(A.token))).status,
        }).toEqual({ url, status: 403 });
      }
      expect(
        (
          await http()
            .patch(`/admin/distributors/${B.did}/quota`)
            .set(as(A.token))
            .send({ addMessages: 1000 })
        ).status,
      ).toBe(403);
      expect((await http().get('/admin/revenue')).status).toBe(401);
      expect(
        (await http().get('/admin/revenue').set(as(adminToken))).status,
      ).toBe(200);
      // APP_ENV=production in this test.
      expect(
        (await http().post('/api/dev/reset-plan').set(as(A.token)).send({}))
          .status,
      ).toBe(403);
    });

    it('WhatsApp sends and bulk jobs stay within the caller’s own customers', async () => {
      // B's customer's number, and a number that is nobody's customer: refused before any send.
      for (const to of ['919000000201', '919999988888']) {
        for (const [url, body] of [
          [
            '/whatsapp/send-bill',
            { to, customerName: 'X', liters: 1, ratePerLiter: 1 },
          ],
          ['/whatsapp/send-text', { to, message: 'hi' }],
          ['/whatsapp/send-template', { to, templateName: 'promo' }],
          [
            '/whatsapp/send-bulk',
            { customers: [{ phone: to, name: 'X' }], templateName: 'promo' },
          ],
        ] as const) {
          const res = await http().post(url).set(as(A.token)).send(body);
          expect({ url, to, status: res.status }).toEqual({
            url,
            to,
            status: 403,
          });
        }
      }
      const job = await http()
        .post('/whatsapp/send-daily-entry-bulk')
        .set(as(B.token))
        .send({ customerIds: [bCustomer], date: day })
        .expect(201);
      const url = `/whatsapp/bulk-job/${job.body.jobId}`;
      expect((await http().get(url).set(as(A.token))).status).toBe(404);
      expect((await http().get(url).set(as(B.token))).status).toBe(200);
    });

    it('saving a month’s payment again updates the one row and keeps its note', async () => {
      const url = `/customers/${aCustomer}/payments`;
      const save = (body: object) =>
        http()
          .post(url)
          .set(as(A.token))
          .send({ year, month, billAmount: 500, ...body });
      // Two phones saving the same month at once: no unique-key error, one row.
      const [r1, r2] = await Promise.all([
        save({ receivedAmount: 100, note: 'cash' }),
        save({ receivedAmount: 200, note: 'cash' }),
      ]);
      expect([r1.status, r2.status]).toEqual([201, 201]);
      const again = await save({ receivedAmount: 300 }).expect(201);
      expect(again.body).toMatchObject({
        customerId: aCustomer,
        receivedAmount: 300,
        note: 'cash',
      });
      const rows = await sql(
        'SELECT received_amount, note FROM payment_entries WHERE cid = ?',
        [aCustomer],
      );
      expect(rows).toHaveLength(1);
      expect([Number(rows[0].received_amount), rows[0].note]).toEqual([
        300,
        'cash',
      ]);
    });

    it('daily message status: one row per day, attempts counted, error cleared once sent', async () => {
      const post = (body: object) =>
        http()
          .post('/whatsapp/daily-message-status')
          .set(as(A.token))
          .send({ customerId: aCustomer, date: day, ...body })
          .expect(201);
      await post({
        status: 'failed',
        errorMessage: 'boom',
        messageContent: 'm1',
      });
      await post({ status: 'pending' });
      const sent = await post({ status: 'sent', providerMessageId: 'wamid.1' });
      expect(sent.body).toMatchObject({
        status: 'sent',
        attemptCount: 3,
        errorMessage: null,
        messageContent: 'm1',
      });
      const rows = await sql(
        "SELECT status, attempt_count, error_message, message_content, provider_message_id FROM message_logs WHERE cid = ? AND type = 'daily'",
        [aCustomer],
      );
      expect(rows).toEqual([
        {
          status: 'sent',
          attempt_count: 3,
          error_message: null,
          message_content: 'm1',
          provider_message_id: 'wamid.1',
        },
      ]);
    });

    it('rejects forged and expired tokens', async () => {
      const forged = new JwtService({ secret: 'not-the-server-secret' }).sign({
        sub: A.uid,
        role: 'admin',
      });
      expect((await http().get('/customers').set(as(forged))).status).toBe(401);
      const expired = app
        .get(JwtService)
        .sign({ sub: A.uid, role: 'user' }, { expiresIn: -10 });
      expect((await http().get('/customers').set(as(expired))).status).toBe(
        401,
      );
    });
  },
);
