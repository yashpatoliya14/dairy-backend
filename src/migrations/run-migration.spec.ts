import { describe, it, expect, vi } from 'vitest';
import { runEach, schemaStatements } from './run-migration.js';

describe('startup migration', () => {
  it('splits the schema into single statements without comments', () => {
    const statements = schemaStatements();
    expect(statements.length).toBeGreaterThan(50);
    expect(statements.some((s) => s.includes('--'))).toBe(false);
    expect(statements).toContain(
      "ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_provider varchar(20) NOT NULL DEFAULT 'email'",
    );
  });

  it('one failing statement does not stop the others', async () => {
    const ran: string[] = [];
    const client = {
      query: async (sql: string) => {
        ran.push(sql);
        if (sql.includes('BAD')) throw new Error('violates foreign key');
      },
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await runEach(client, 'SELECT 1;\n-- note; here\nBAD 2;\nSELECT 3;');
    log.mockRestore();
    expect(failed).toBe(1);
    // The whole script first (one transaction), then statement by statement.
    expect(ran.slice(1)).toEqual(['SELECT 1', 'BAD 2', 'SELECT 3']);
  });
});

describe('startup migration, healthy database', () => {
  it('applies the whole schema in one round trip', async () => {
    const ran: string[] = [];
    const failed = await runEach({ query: async (sql: string) => void ran.push(sql) }, 'SELECT 1;\nSELECT 2;');
    expect(failed).toBe(0);
    expect(ran).toHaveLength(1);
  });

  it('the schema no longer renames daily_message_logs (done once, guarded, before it)', () => {
    expect(schemaStatements().some((s) => s.includes('daily_message_logs'))).toBe(false);
  });
});
