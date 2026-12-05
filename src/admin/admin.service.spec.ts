import { describe, expect, it, vi } from 'vitest';
import { planSummary } from '../distributors/plan.js';
import { AdminService } from './admin.service.js';

/** AdminService over one in-memory dairy; `d` is its plan row. Audit rows are captured. */
function setup(d: any = { createdAt: new Date('2026-01-01') }) {
  const audit: any[][] = [];
  const execute = vi.fn(async (sql: string, params: any[]) => {
    if (sql.startsWith('INSERT INTO admin_audit')) audit.push(params);
    return [];
  });
  const flush = vi.fn();
  const repo = {
    findOne: vi.fn(async () => ({ did: 'd1', plan: d })),
    findAll: vi.fn(async () => [{ did: 'd1', plan: d }]),
    getEntityManager: () => ({ flush, getConnection: () => ({ execute }) }),
  };
  return { service: new AdminService(repo as any, {} as any), d, audit, flush };
}

describe('AdminService', () => {
  it('sets a plan, starting today, and records who changed what', async () => {
    const { service, d, audit } = setup();
    const res = await service.changePlan('admin-1', 'd1', {
      tier: 'standard',
      periodMonths: 12,
      note: 'paid in cash',
    });
    // A yearly plan gives all 12 months of messages at once.
    expect(res.plan).toMatchObject({
      status: 'active',
      tier: 'standard',
      customers: 200,
      periodMonths: 12,
      quota: 2400,
    });
    expect(d.planStartedAt).toBeInstanceOf(Date);
    expect(audit).toHaveLength(1);
    const [admin, did, action, before, after, note] = audit[0];
    expect([admin, did, action, note]).toEqual([
      'admin-1',
      'd1',
      'plan',
      'paid in cash',
    ]);
    expect(JSON.parse(before).planTier).toBeNull();
    expect(JSON.parse(after).planTier).toBe('standard');
  });

  it('extends the renewal date and refuses to extend when there is no dated plan', async () => {
    const { service, d } = setup();
    await expect(
      service.changePlan('a', 'd1', { extendDays: 5 }),
    ).rejects.toThrow(/no dated paid plan/);
    await service.changePlan('a', 'd1', { tier: 'starter' });
    const before = new Date(planSummary(d).renewsAt!).getTime();
    await service.changePlan('a', 'd1', { extendDays: 10 });
    expect(new Date(planSummary(d).renewsAt!).getTime() - before).toBe(
      10 * 86_400_000,
    );
  });

  it('removes a plan, restarts the trial, and validates input', async () => {
    const { service, d } = setup();
    await service.changePlan('a', 'd1', { tier: 'custom', customers: 450 });
    expect(planSummary(d)).toMatchObject({
      tier: 'custom',
      customers: 450,
      quota: 450,
    });
    await service.changePlan('a', 'd1', { restartTrial: true });
    expect(planSummary(d)).toMatchObject({
      status: 'trial',
      quota: 100,
      used: 0,
    });
    await expect(
      service.changePlan('a', 'd1', { tier: 'gold' as any }),
    ).rejects.toThrow(/tier must be/);
    await expect(
      service.changePlan('a', 'd1', { tier: 'custom' }),
    ).rejects.toThrow(/customers/);
    await expect(
      service.changePlan('a', 'd1', { tier: 'starter', periodMonths: 6 }),
    ).rejects.toThrow(/periodMonths/);
    await expect(
      service.changePlan('a', 'd1', { extendDays: -1 }),
    ).rejects.toThrow(/extendDays/);
  });

  it('adds messages and gives back used ones, with an audit row each', async () => {
    const { service, d, audit } = setup({
      createdAt: new Date('2026-01-01'),
      planTier: 'starter',
      planStartedAt: new Date(),
      messagesLeft: 10,
      messagesUsed: 90,
    });
    await service.changeQuota('a', 'd1', { addMessages: 200 });
    expect(planSummary(d)).toMatchObject({ quota: 300, used: 90, left: 210 });
    await service.changeQuota('a', 'd1', { resetUsage: true });
    expect(planSummary(d)).toMatchObject({ quota: 300, used: 0, left: 300 });
    await expect(
      service.changeQuota('a', 'd1', { addMessages: 0 }),
    ).rejects.toThrow(/addMessages/);
    expect(audit.map((r) => r[2])).toEqual(['quota', 'quota']);
  });

  it('lists purchases with the dairy name and phone, filtered by dairy and date', async () => {
    const find = vi.fn(async () => [
      {
        orderId: 'o1',
        amount: 10000,
        selection: { topup: 400 },
        status: 'paid',
        createdAt: new Date(),
        paidAt: new Date(),
        distributor: {
          did: 'd1',
          dairyName: 'Shree',
          user: { phoneNumber: '99' },
        },
      },
    ]);
    const service = new AdminService({} as any, { find } as any);
    const res = await service.planPayments({ did: 'd1', from: '2027-03-01' });
    expect((find.mock.calls[0] as any[])[0]).toEqual({
      distributor: { did: 'd1' },
      createdAt: { $gte: new Date('2027-03-01') },
    });
    expect(res.items[0]).toMatchObject({
      orderId: 'o1',
      type: 'topup',
      amount: 100,
      did: 'd1',
      dairyName: 'Shree',
      phone: '99',
    });
  });
});
