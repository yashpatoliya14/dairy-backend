import { describe, expect, it } from 'vitest';
import { DEFAULT_CATALOG, type PlanCatalog } from '../distributors/plan.js';
import {
  applyCatalogPatch,
  normalizeCatalog,
  publicCatalog,
  validateCatalog,
} from './plan-catalog.js';

const patch = (section: string, p: unknown, c: PlanCatalog = DEFAULT_CATALOG) =>
  applyCatalogPatch(c, section, p);

describe('plan catalog', () => {
  it('the launch catalog is ₹99 / ₹199 / Custom ₹1 per customer less ₹1, 10% yearly, ₹0.25 extra messages', () => {
    expect(validateCatalog(DEFAULT_CATALOG)).toEqual([]);
    expect(DEFAULT_CATALOG.plans.starter).toMatchObject({
      price: 99,
      customers: 100,
      messages: 100,
      active: true,
    });
    expect(DEFAULT_CATALOG.plans.standard).toMatchObject({
      price: 199,
      customers: 200,
      messages: 200,
      active: true,
    });
    expect(DEFAULT_CATALOG.plans.custom).toMatchObject({
      pricePerCustomer: 1,
      discount: 1,
      minCustomers: 300,
      step: 100,
    });
    expect(DEFAULT_CATALOG.yearly.discountPercent).toBe(10);
    expect(DEFAULT_CATALOG.topup).toMatchObject({
      pricePerMessage: 0.25,
      packs: [100, 500, 1000, 2000],
    });
  });

  it('edits one plan and leaves the rest and the original alone', () => {
    const { next, errors } = patch('starter', {
      price: 129,
      messages: 150,
      name: '  Basic ',
      note: 'ignored',
    });
    expect(errors).toEqual([]);
    expect(next.plans.starter).toMatchObject({
      name: 'Basic',
      price: 129,
      messages: 150,
      customers: 100,
    });
    expect(next.plans.standard).toEqual(DEFAULT_CATALOG.plans.standard);
    expect(DEFAULT_CATALOG.plans.starter.price).toBe(99);
  });

  it('turns a plan off and on', () => {
    const off = patch('standard', { active: false });
    expect(off.errors).toEqual([]);
    expect(off.next.plans.standard.active).toBe(false);
    expect(
      patch('standard', { active: true }, off.next).next.plans.standard.active,
    ).toBe(true);
  });

  it('keeps at least one plan on sale', () => {
    let c = patch('starter', { active: false }).next;
    c = patch('standard', { active: false }, c).next;
    expect(patch('custom', { active: false }, c).errors).toEqual([
      expect.stringMatching(/At least one plan/),
    ]);
  });

  it('rejects unknown fields, wrong types and out-of-range values with readable messages', () => {
    expect(patch('starter', { prize: 10 }).errors).toEqual([
      'Unknown field: prize',
    ]);
    expect(patch('starter', { price: '99' }).errors[0]).toMatch(
      /Price per month must be a whole number from 1/,
    );
    expect(patch('starter', { price: 99.5 }).errors[0]).toMatch(/whole number/);
    expect(patch('starter', { customers: 0 }).errors[0]).toMatch(/Customers/);
    expect(patch('starter', { name: '   ' }).errors[0]).toMatch(
      /Name must be 1 to 40/,
    );
    expect(patch('starter', { active: 'yes' }).errors[0]).toMatch(
      /Active must be true or false/,
    );
    expect(patch('yearly', { discountPercent: 95 }).errors[0]).toMatch(
      /Yearly discount/,
    );
    expect(patch('topup', { pricePerMessage: 0.255 }).errors[0]).toMatch(
      /at most 2 decimals/,
    );
    expect(patch('gold', { price: 1 }).errors[0]).toMatch(/Unknown part/);
    expect(patch('starter', {}).errors).toEqual(['Nothing to change']);
    expect(patch('starter', null).errors).toEqual(['Nothing to change']);
  });

  it('checks Custom rules: largest ≥ smallest and the discount below the smallest price', () => {
    expect(patch('custom', { maxCustomers: 200 }).errors[0]).toMatch(
      /largest Custom plan/,
    );
    expect(patch('custom', { discount: 300 }).errors[0]).toMatch(
      /Custom discount/,
    );
    expect(
      patch('custom', {
        pricePerCustomer: 0.75,
        discount: 0,
        minCustomers: 250,
        step: 50,
      }).errors,
    ).toEqual([]);
  });

  it('extra-message packs are sorted, distinct, and the smallest costs at least ₹1', () => {
    expect(
      patch('topup', { packs: [2000, 100, 500] }).next.topup.packs,
    ).toEqual([100, 500, 2000]);
    expect(patch('topup', { packs: [100, 100] }).errors[0]).toMatch(/Packs/);
    expect(patch('topup', { packs: [] }).errors[0]).toMatch(/Packs/);
    expect(
      patch('topup', { packs: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).errors[0],
    ).toMatch(/1 to 8/);
    expect(patch('topup', { packs: [2] }).errors[0]).toMatch(/at least ₹1/);
  });

  it('a stored catalog missing newer fields gets the defaults; bad values are dropped', () => {
    const stored = {
      plans: { starter: { price: 129, active: 'no' } },
      yearly: { discountPercent: 15 },
    };
    const c = normalizeCatalog(JSON.stringify(stored));
    expect(c.plans.starter).toMatchObject({
      price: 129,
      active: true,
      customers: 100,
    });
    expect(c.yearly.discountPercent).toBe(15);
    expect(c.trial).toEqual(DEFAULT_CATALOG.trial);
    expect(normalizeCatalog('not json')).toEqual(DEFAULT_CATALOG);
    expect(normalizeCatalog(null)).toEqual(DEFAULT_CATALOG);
  });

  it('the app gets the plans, yearly, extra messages and trial, never our costs', () => {
    const pub = publicCatalog(DEFAULT_CATALOG) as Record<string, unknown>;
    expect(Object.keys(pub).sort()).toEqual([
      'plans',
      'topup',
      'trial',
      'yearly',
    ]);
    expect(pub.costs).toBeUndefined();
  });
});
