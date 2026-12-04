import 'dotenv/config';
// @ts-ignore
import pg from 'pg';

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

  console.log('Running migration: creating daily_message_logs and payment_entries tables...');
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.daily_message_logs (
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

    CREATE INDEX IF NOT EXISTS idx_daily_message_dist_date ON public.daily_message_logs (did, entry_date);
    CREATE INDEX IF NOT EXISTS idx_daily_message_cust_date ON public.daily_message_logs (cid, entry_date);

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
    -- Weekly/monthly/other bill messages sent today (daily messages are counted from daily_message_logs)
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
    UPDATE public.distributors SET plan_started_at = now() WHERE plan_started_at > now() + interval '24 months';
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_period_months integer NOT NULL DEFAULT 1;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_started_at timestamptz;
    ALTER TABLE public.distributors ADD COLUMN IF NOT EXISTS plan_tier varchar(16);
    -- Existing admin-set plans are custom plans.
    UPDATE public.distributors SET plan_tier = 'custom' WHERE plan_tier IS NULL AND plan_customers IS NOT NULL;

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
  `);

  console.log('Migration completed successfully.');
  await client.end();
}

if (process.argv[1]?.endsWith('run-migration.ts') || process.argv[1]?.endsWith('run-migration.js')) {
  runMigration().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
