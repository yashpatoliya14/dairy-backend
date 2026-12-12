import 'dotenv/config';
// @ts-ignore
import pg from 'pg';
import { DEFAULT_CATALOG } from '../distributors/plan.js';

/** Idempotent schema changes; runs on every startup. */
export async function runMigration() {
  const rawUrl = process.env.DATABASE_URL || '';
  const connectionString = rawUrl.includes('?')
    ? rawUrl.replace(/[?&]sslmode=[^&]+/, '')
    : rawUrl;
  const client = new pg.Client({
    connectionString,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();

  console.log(
    'Running migration: creating message_logs and payment_entries tables...',
  );
  // Was daily_message_logs; renamed in place (data kept) before the CREATE below can make an empty one.
  // Skipped once message_logs exists: prod has both, and the failing rename blocked every change after 5 Dec.
  try {
    await client.query(`DO $$ BEGIN
      IF to_regclass('public.daily_message_logs') IS NOT NULL AND to_regclass('public.message_logs') IS NULL THEN
        ALTER TABLE public.daily_message_logs RENAME TO message_logs;
      END IF;
    END $$`);
  } catch (err) {
    console.error('[Migration] Rename of daily_message_logs failed:', (err as Error).message);
  }
  const failed = await runEach(client, SCHEMA_SQL);

  // Launch plan catalog, only when there is none yet (admins edit it in the admin panel).
  await client.query(
    'INSERT INTO public.plan_catalog (id, config) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING',
    [JSON.stringify(DEFAULT_CATALOG)],
  );

  console.log(
    failed
      ? `Migration finished: ${failed} step(s) failed, see the errors above.`
      : 'Migration completed successfully.',
  );
  await client.end();
}

const SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS public.message_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      cid uuid NOT NULL REFERENCES public.customers(cid) ON DELETE CASCADE,
      did uuid NOT NULL REFERENCES public.distributors(did) ON DELETE CASCADE,
      uid uuid NOT NULL REFERENCES public.users(uid) ON DELETE CASCADE,
      entry_date date NOT NULL,
      status varchar(50) NOT NULL DEFAULT 'not_sent',
      message_content text,
      attempt_count integer NOT NULL DEFAULT 0,
      last_attempted_at timestamptz,
      provider_message_id varchar(255),
      error_message text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_daily_message_distributor_customer_date UNIQUE (did, cid, entry_date)
    );

    CREATE INDEX IF NOT EXISTS idx_daily_message_dist_date ON public.message_logs (did, entry_date);
    CREATE INDEX IF NOT EXISTS idx_daily_message_cust_date ON public.message_logs (cid, entry_date);
    -- Message type (daily, weekly, biweekly, monthly); existing rows were all daily messages.
    ALTER TABLE public.message_logs ADD COLUMN IF NOT EXISTS type varchar(16) NOT NULL DEFAULT 'daily';
    ALTER TABLE public.message_logs DROP CONSTRAINT IF EXISTS uq_daily_message_distributor_customer_date;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_message_logs_distributor_customer_type_date ON public.message_logs (did, cid, type, entry_date);

    CREATE TABLE IF NOT EXISTS public.payment_entries (
      pid uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      cid uuid NOT NULL REFERENCES public.customers(cid) ON DELETE CASCADE,
      did uuid NOT NULL REFERENCES public.distributors(did) ON DELETE CASCADE,
      uid uuid NOT NULL REFERENCES public.users(uid) ON DELETE CASCADE,
      year integer NOT NULL,
      month integer NOT NULL,
      bill_amount numeric(12, 2) NOT NULL DEFAULT 0.00,
      received_amount numeric(12, 2) NOT NULL DEFAULT 0.00,
      note text,
      received_date date NOT NULL DEFAULT CURRENT_DATE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_payment_entries_customer_year_month UNIQUE (cid, year, month)
    );

    CREATE INDEX IF NOT EXISTS idx_payment_entries_dist_year_month ON public.payment_entries (did, year, month);
    CREATE INDEX IF NOT EXISTS idx_payment_entries_cust_year_month ON public.payment_entries (cid, year, month);

    CREATE INDEX IF NOT EXISTS idx_milk_entries_dist_entry_date ON public.milk_entries (did, entry_date);
    CREATE INDEX IF NOT EXISTS idx_milk_entries_cust_entry_date ON public.milk_entries (cid, entry_date);

    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_provider varchar(20) NOT NULL DEFAULT 'email';
    -- Deleted by the owner in the app (soft delete); signing in again restores the account.
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

    -- Every table has created_at and updated_at; rows that existed before get the migration time.
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.milk_entries ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.milk_entries ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;

    -- Other items (ghee, paneer...) bought alongside milk, billed separately per month
    ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS other_items_enabled boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS public.other_item_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      cid uuid NOT NULL REFERENCES public.customers(cid) ON DELETE CASCADE,
      did uuid NOT NULL REFERENCES public.distributors(did) ON DELETE CASCADE,
      uid uuid NOT NULL REFERENCES public.users(uid) ON DELETE CASCADE,
      entry_date date NOT NULL,
      name varchar(120) NOT NULL,
      amount numeric(12, 2) NOT NULL CHECK (amount >= 0),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_other_items_dist_date ON public.other_item_entries (did, entry_date);
    CREATE INDEX IF NOT EXISTS idx_other_items_cust_date ON public.other_item_entries (cid, entry_date);

    -- Subscription plan + monthly WhatsApp quota per distributor
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_customers integer;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_daily boolean NOT NULL DEFAULT false;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_weekly boolean NOT NULL DEFAULT false;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_biweekly boolean NOT NULL DEFAULT false;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_qr boolean NOT NULL DEFAULT false;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS quota_month varchar(7);
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS quota_used integer NOT NULL DEFAULT 0;
    -- Weekly/monthly/other bill messages sent today (daily messages are counted from message_logs)
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS sent_day varchar(10);
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS sent_day_count integer NOT NULL DEFAULT 0;
    -- Extra WhatsApp messages bought (top-up) for one quota month
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS topup_month varchar(7);
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS topup_messages integer NOT NULL DEFAULT 0;
    -- Set by the test-server plan reset to restart the free trial
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;
    -- Payment QR (base64 PNG/JPEG) printed on this dairy's PDF bills; per account, not per phone
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS payment_qr text;

    -- Every admin change to a dairy's plan or message quota: who, what, before and after
    CREATE TABLE IF NOT EXISTS public.admin_audit (
      id bigserial PRIMARY KEY,
      admin_uid uuid NOT NULL,
      did uuid NOT NULL REFERENCES public.distributors(did) ON DELETE CASCADE,
      action varchar(32) NOT NULL,
      before jsonb,
      after jsonb,
      note text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_admin_audit_did ON public.admin_audit (did, created_at DESC);
    -- Undo plan starts pushed years ahead by the old carry-over bug (cheaper plans multiplied unused days).
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_started_at timestamptz;
    UPDATE public.distributors SET plan_started_at = now() WHERE plan_started_at > now() + interval '24 months';
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_period_months integer NOT NULL DEFAULT 1;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_tier varchar(16);
    -- Existing admin-set plans are custom plans.
    UPDATE public.distributors SET plan_tier = 'custom' WHERE plan_tier IS NULL AND plan_customers IS NOT NULL;

    -- Plan, trial and message balance, one row per distributor (moved off distributors; the old
    -- columns there are no longer read and stay only so a rollback still works).
    CREATE TABLE IF NOT EXISTS public.distributor_plans (
      pid uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      did uuid NOT NULL UNIQUE REFERENCES public.distributors(did) ON DELETE CASCADE,
      tier varchar(16),
      customers integer,
      period_months integer NOT NULL DEFAULT 1,
      started_at timestamptz,
      trial_started_at timestamptz,
      messages_left integer NOT NULL DEFAULT 0,
      messages_used integer NOT NULL DEFAULT 0,
      sent_day varchar(10),
      sent_day_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- Copy each distributor once. Balance = what was left of this month's quota and top-up, plus the
    -- months still to come on an active plan (a yearly plan now gives all its messages up front).
    INSERT INTO public.distributor_plans
      (did, tier, customers, period_months, started_at, trial_started_at, messages_left, messages_used, sent_day, sent_day_count)
    SELECT d.did, d.plan_tier, d.plan_customers, d.plan_period_months, d.plan_started_at,
      COALESCE(d.trial_started_at, GREATEST(d.created_at, '2026-11-29T00:00:00+05:30'::timestamptz)),
      CASE WHEN NOT q.active THEN 0 ELSE GREATEST(0,
        q.monthly
        + CASE WHEN d.topup_month = q.month THEN d.topup_messages ELSE 0 END
        - CASE WHEN d.quota_month = q.month THEN d.quota_used ELSE 0 END
        + CASE WHEN q.paid AND d.plan_started_at IS NOT NULL
               THEN q.monthly * GREATEST(0, d.plan_period_months - 1
                      - (EXTRACT(YEAR FROM age(now(), d.plan_started_at)) * 12 + EXTRACT(MONTH FROM age(now(), d.plan_started_at)))::int)
               ELSE 0 END) END,
      CASE WHEN d.quota_month = q.month THEN d.quota_used ELSE 0 END,
      d.sent_day, d.sent_day_count
    FROM public.distributors d
    CROSS JOIN LATERAL (SELECT
      to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS month,
      CASE WHEN d.plan_tier = 'starter' THEN 100
           WHEN d.plan_tier = 'standard' THEN 200
           WHEN d.plan_customers IS NOT NULL THEN d.plan_customers
           ELSE 100 END AS monthly) q0
    CROSS JOIN LATERAL (SELECT q0.month, q0.monthly,
      -- Same rules as planSummary: a dated plan lapses at start + period; an undated one never does.
      (d.plan_tier IS NOT NULL OR d.plan_customers IS NOT NULL)
        AND (d.plan_started_at IS NULL OR d.plan_started_at + make_interval(months => d.plan_period_months) > now()) AS paid) q1
    CROSS JOIN LATERAL (SELECT q1.month, q1.monthly, q1.paid,
      q1.paid OR ((d.plan_tier IS NULL AND d.plan_customers IS NULL)
        AND COALESCE(d.trial_started_at, GREATEST(d.created_at, '2026-11-29T00:00:00+05:30'::timestamptz)) + interval '30 days' > now()) AS active) q
    ON CONFLICT (did) DO NOTHING;

    -- What a plan gives and costs, fixed when bought or set by an admin, so plan catalog edits
    -- apply to new purchases and renewals, never to a running plan.
    ALTER TABLE public.distributor_plans ADD COLUMN IF NOT EXISTS terms jsonb;
    -- WhatsApp messages sent in one month (IST), for the admin dashboard's messages and WhatsApp cost.
    ALTER TABLE public.distributor_plans ADD COLUMN IF NOT EXISTS sent_month varchar(7);
    ALTER TABLE public.distributor_plans ADD COLUMN IF NOT EXISTS sent_month_count integer NOT NULL DEFAULT 0;
    -- Plans from before terms were kept: the launch prices they were sold at.
    UPDATE public.distributor_plans SET updated_at = now(), terms = jsonb_build_object(
      'name', CASE tier WHEN 'starter' THEN 'Starter' WHEN 'standard' THEN 'Standard' ELSE 'Custom' END,
      'customers', CASE tier WHEN 'starter' THEN 100 WHEN 'standard' THEN 200 ELSE customers END,
      'messages', CASE tier WHEN 'starter' THEN 100 WHEN 'standard' THEN 200 ELSE customers END,
      'listPrice', CASE tier WHEN 'starter' THEN 99 WHEN 'standard' THEN 199 ELSE GREATEST(1, customers - 1) END,
      'periodPrice', ROUND(
        (CASE tier WHEN 'starter' THEN 99 WHEN 'standard' THEN 199 ELSE GREATEST(1, customers - 1) END)
        * period_months * (CASE WHEN period_months = 12 THEN 0.9 ELSE 1 END)))
    WHERE terms IS NULL AND (tier IN ('starter', 'standard') OR customers IS NOT NULL);

    -- Plans on sale (prices, limits, on/off), yearly discount, extra messages and free trial: one row,
    -- edited in the admin panel and seeded below with the launch catalog.
    CREATE TABLE IF NOT EXISTS public.plan_catalog (
      id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      config jsonb NOT NULL,
      updated_by uuid,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    -- Every admin change to the plan catalog: who, which part, before and after (insert-only)
    CREATE TABLE IF NOT EXISTS public.plan_catalog_audit (
      id bigserial PRIMARY KEY,
      admin_uid uuid NOT NULL,
      section varchar(16) NOT NULL,
      before jsonb,
      after jsonb,
      note text,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_plan_catalog_audit_created ON public.plan_catalog_audit (created_at DESC);

    -- Razorpay orders for plan purchases; 'selection' is applied to the distributor once paid.
    CREATE TABLE IF NOT EXISTS public.plan_payments (
      order_id varchar(64) PRIMARY KEY,
      did uuid NOT NULL REFERENCES public.distributors(did) ON DELETE CASCADE,
      amount integer NOT NULL,
      selection jsonb NOT NULL,
      status varchar(16) NOT NULL DEFAULT 'created',
      payment_id varchar(64),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS idx_plan_payments_did ON public.plan_payments (did, created_at DESC);
    ALTER TABLE public.plan_payments ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP;

    -- Milk entry request IDs already applied, so app retries never add milk twice
    CREATE TABLE IF NOT EXISTS public.entry_requests (
      request_id uuid PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    DELETE FROM public.entry_requests WHERE created_at < now() - interval '90 days';

    -- Ensure milk_entries cascades on customer delete
    ALTER TABLE public.milk_entries DROP CONSTRAINT IF EXISTS milk_entries_cid_foreign;
    ALTER TABLE public.milk_entries ADD CONSTRAINT milk_entries_cid_foreign FOREIGN KEY (cid) REFERENCES public.customers(cid) ON DELETE CASCADE;

    -- Ensure user expiry columns use timestamptz
    ALTER TABLE public.users ALTER COLUMN reset_expires_at TYPE TIMESTAMPTZ USING reset_expires_at::timestamptz;
    ALTER TABLE public.users ALTER COLUMN verification_expires_at TYPE TIMESTAMPTZ USING verification_expires_at::timestamptz;

    -- Ensure authorized platform owners have ADMIN role
    UPDATE public.users 
    SET role = 'admin' 
    WHERE LOWER(email) IN ('hareshsambad426@gmail.com', 'yashpatoliya14@gmail.com');
`;

/** The schema SQL as single statements (comments dropped; no statement has a ';' inside it). */
export function schemaStatements(sql = SCHEMA_SQL): string[] {
  return sql
    .replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Runs the schema in one round trip (fast boot). Sent as one query it is one transaction, so if any
 * statement fails on this database's data, nothing applied: then each statement runs on its own, the
 * failing ones are logged, and the rest still apply.
 */
export async function runEach(
  client: { query: (sql: string) => Promise<unknown> },
  sql: string,
): Promise<number> {
  try {
    await client.query(sql);
    return 0;
  } catch (err) {
    console.error(
      '[Migration] Schema failed as one transaction, applying statement by statement:',
      (err as Error).message,
    );
  }
  let failed = 0;
  for (const statement of schemaStatements(sql)) {
    try {
      await client.query(statement);
    } catch (err) {
      failed++;
      console.error(
        `[Migration] Step failed, the others still ran: ${statement.replace(/\s+/g, ' ').slice(0, 200)}\n  ${(err as Error).message}`,
      );
    }
  }
  return failed;
}

if (
  process.argv[1]?.endsWith('run-migration.ts') ||
  process.argv[1]?.endsWith('run-migration.js')
) {
  runMigration().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
