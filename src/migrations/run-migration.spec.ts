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
        if (sql.startsWith('BAD')) throw new Error('violates foreign key');
      },
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await runEach(client, 'SELECT 1;\n-- note; here\nBAD 2;\nSELECT 3;');
    log.mockRestore();
    expect(failed).toBe(1);
    expect(ran).toEqual(['SELECT 1', 'BAD 2', 'SELECT 3']);
  });
});
