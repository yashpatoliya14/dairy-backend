import { describe, expect, it, vi } from 'vitest';
import { planSummary } from '../distributors/plan.js';
import { AdminService } from './admin.service.js';

/** AdminService over one in-memory dairy; audit rows are captured. */
function setup(d: any = { did: 'd1', createdAt: new Date('2026-01-01') }) {
  const audit: any[][] = [];
  const execute = vi.fn(async (sql: string, params: any[]) => {
    if (sql.startsWith('INSERT INTO admin_audit')) audit.push(params);
    return [];
  });
  const flush = vi.fn();
  const repo = {
    findOne: vi.fn(async () => d),
    findAll: vi.fn(async () => [d]),
    getEntityManager: () => ({ flush, getConnection: () => ({ execute }) }),
  };
  return { service: new AdminService(repo as any), d, audit, flush };
}

describe('AdminService', () => {
  it('sets a plan, starting today, and records who changed what', async () => {
    const { service, d, audit } = setup();
    const res = await service.changePlan('admin-1', 'd1', { tier: 'standard', periodMonths: 12, note: 'paid in cash' });
    expect(res.plan).toMatchObject({ status: 'active', tier: 'standard', customers: 200, periodMonths: 12 });
    expect(d.planStartedAt).toBeInstanceOf(Date);
    expect(audit).toHaveLength(1);
    const [admin, did, action, before, after, note] = audit[0];
    expect([admin, did, action, note]).toEqual(['admin-1', 'd1', 'plan', 'paid in cash']);
    expect(JSON.parse(before).planTier).toBeNull();
    expect(JSON.parse(after).planTier).toBe('standard');
  });

  it('extends the renewal date and refuses to extend when there is no dated plan', async () => {
    const { service, d } = setup();
    await expect(service.changePlan('a', 'd1', { extendDays: 5 })).rejects.toThrow(/no dated paid plan/);
    await service.changePlan('a', 'd1', { tier: 'starter' });
    const before = new Date(planSummary(d).renewsAt!).getTime();
    await service.changePlan('a', 'd1', { extendDays: 10 });
    expect(new Date(planSummary(d).renewsAt!).getTime() - before).toBe(10 * 86_400_000);
  });

  it('removes a plan, restarts the trial, and validates input', async () => {
    const { service, d } = setup();
    await service.changePlan('a', 'd1', { tier: 'custom', customers: 450 });
    expect(planSummary(d)).toMatchObject({ tier: 'custom', customers: 450, quota: 450 });
    await service.changePlan('a', 'd1', { restartTrial: true });
    expect(planSummary(d).status).toBe('trial');
    await expect(service.changePlan('a', 'd1', { tier: 'gold' as any })).rejects.toThrow(/tier must be/);
    await expect(service.changePlan('a', 'd1', { tier: 'custom' })).rejects.toThrow(/customers/);
    await expect(service.changePlan('a', 'd1', { tier: 'starter', periodMonths: 6 })).rejects.toThrow(/periodMonths/);
    await expect(service.changePlan('a', 'd1', { extendDays: -1 })).rejects.toThrow(/extendDays/);
  });

  it('adds messages for this month and resets usage, with an audit row each', async () => {
    const month = planSummary({}).month;
    const { service, d, audit } = setup({ did: 'd1', createdAt: new Date('2026-01-01'), planTier: 'starter', planStartedAt: new Date(), quotaMonth: month, quotaUsed: 90 });
    await service.changeQuota('a', 'd1', { addMessages: 200 });
    expect(planSummary(d)).toMatchObject({ quota: 300, used: 90, topup: 200 });
    await service.changeQuota('a', 'd1', { resetUsage: true });
    expect(planSummary(d).used).toBe(0);
    await expect(service.changeQuota('a', 'd1', { addMessages: 0 })).rejects.toThrow(/addMessages/);
    expect(audit.map((r) => r[2])).toEqual(['quota', 'quota']);
  });
});
