// Validation and merging for the plan catalog that admins edit. Pure, so it is easy to test.
import {
  DEFAULT_CATALOG,
  PLAN_MAX_CUSTOMERS,
  TOPUP_MAX,
  isFixedTier,
  type PlanCatalog,
} from '../distributors/plan.js';

/** Parts of the catalog an admin edits one at a time (each change is one audit row). */
export const CATALOG_SECTIONS = [
  'starter',
  'standard',
  'custom',
  'yearly',
  'topup',
  'trial',
  'costs',
] as const;
export type CatalogSection = (typeof CATALOG_SECTIONS)[number];
export const isCatalogSection = (s: unknown): s is CatalogSection =>
  (CATALOG_SECTIONS as readonly unknown[]).includes(s);

type Spec =
  | { kind: 'bool'; label: string }
  | { kind: 'text'; label: string; max: number }
  | {
      kind: 'number';
      label: string;
      min: number;
      max: number;
      decimals: number;
    }
  | { kind: 'packs'; label: string };

const num = (label: string, min: number, max: number, decimals = 0): Spec => ({
  kind: 'number',
  label,
  min,
  max,
  decimals,
});
const name: Spec = { kind: 'text', label: 'Name', max: 40 };
const active: Spec = { kind: 'bool', label: 'Active' };
const fixed: Record<string, Spec> = {
  name,
  active,
  price: num('Price per month', 1, 100_000),
  customers: num('Customers', 1, PLAN_MAX_CUSTOMERS),
  messages: num('Messages per month', 1, 1_000_000),
  popular: { kind: 'bool', label: 'Most popular' },
};

/** Every editable field, its type and allowed range. */
export const CATALOG_SPECS: Record<CatalogSection, Record<string, Spec>> = {
  starter: fixed,
  standard: fixed,
  custom: {
    name,
    active,
    pricePerCustomer: num('Price per customer', 0.01, 1000, 2),
    discount: num('Discount', 0, 100_000, 2),
    minCustomers: num('Smallest plan', 1, PLAN_MAX_CUSTOMERS),
    step: num('Step', 1, 10_000),
    maxCustomers: num('Largest plan', 1, PLAN_MAX_CUSTOMERS),
    messagesPerCustomer: num('Messages per customer', 1, 100),
  },
  yearly: { active, discountPercent: num('Yearly discount (%)', 0, 90) },
  topup: {
    active,
    pricePerMessage: num('Price per message', 0.01, 100, 2),
    packs: { kind: 'packs', label: 'Packs' },
  },
  trial: {
    days: num('Trial days', 1, 365),
    customers: num('Trial customers', 1, PLAN_MAX_CUSTOMERS),
    messages: num('Trial messages per month', 1, 1_000_000),
  },
  costs: { whatsappCost: num('WhatsApp cost per message', 0, 100, 4) },
};

const MAX_PACKS = 8;

/** The section's current values. */
export function sectionOf(
  c: PlanCatalog,
  s: CatalogSection,
): Record<string, unknown> {
  return (s === 'starter' || s === 'standard' || s === 'custom'
    ? c.plans[s]
    : c[s]) as unknown as Record<string, unknown>;
}

function decimalsOk(v: number, decimals: number) {
  const scaled = v * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** The field's value cleaned up (trimmed text, sorted packs), or an error message. */
function checkField(
  spec: Spec,
  v: unknown,
): { value: unknown } | { error: string } {
  switch (spec.kind) {
    case 'bool':
      return typeof v === 'boolean'
        ? { value: v }
        : { error: `${spec.label} must be true or false` };
    case 'text': {
      const t = typeof v === 'string' ? v.trim() : '';
      return t.length >= 1 && t.length <= spec.max
        ? { value: t }
        : { error: `${spec.label} must be 1 to ${spec.max} characters` };
    }
    case 'number': {
      const ok =
        typeof v === 'number' &&
        Number.isFinite(v) &&
        v >= spec.min &&
        v <= spec.max &&
        decimalsOk(v, spec.decimals);
      if (ok) return { value: v };
      return {
        error:
          spec.decimals === 0
            ? `${spec.label} must be a whole number from ${spec.min} to ${spec.max}`
            : `${spec.label} must be from ${spec.min} to ${spec.max}, with at most ${spec.decimals} decimals`,
      };
    }
    case 'packs': {
      const ok =
        Array.isArray(v) &&
        v.length >= 1 &&
        v.length <= MAX_PACKS &&
        v.every((n) => Number.isInteger(n) && n >= 1 && n <= TOPUP_MAX) &&
        new Set(v).size === v.length;
      return ok
        ? { value: [...(v as number[])].sort((a, b) => a - b) }
        : {
            error: `${spec.label} must be 1 to ${MAX_PACKS} different whole numbers of messages from 1 to ${TOPUP_MAX}`,
          };
    }
  }
}

/** Rules across fields and sections. Empty when the catalog can be used. */
export function validateCatalog(c: PlanCatalog): string[] {
  const errors: string[] = [];
  for (const s of CATALOG_SECTIONS) {
    const values = sectionOf(c, s);
    for (const [key, spec] of Object.entries(CATALOG_SPECS[s])) {
      const r = checkField(spec, values?.[key]);
      if ('error' in r) errors.push(`${s}: ${r.error}`);
    }
  }
  if (errors.length) return errors;
  const custom = c.plans.custom;
  if (custom.maxCustomers < custom.minCustomers)
    errors.push(
      'The largest Custom plan must be at least the smallest Custom plan',
    );
  if (custom.minCustomers * custom.pricePerCustomer - custom.discount < 1)
    errors.push(
      'The Custom discount must be smaller than the price of the smallest Custom plan',
    );
  if (!c.plans.starter.active && !c.plans.standard.active && !custom.active)
    errors.push(
      'At least one plan must stay active, or dairies cannot buy any plan',
    );
  if (Math.min(...c.topup.packs) * c.topup.pricePerMessage < 1)
    errors.push(
      'The smallest pack must cost at least ₹1 (the payment minimum)',
    );
  return errors;
}

/** `patch` applied to one section, with every error found. `next` is only usable when there are none. */
export function applyCatalogPatch(
  c: PlanCatalog,
  section: string,
  patch: unknown,
): { next: PlanCatalog; errors: string[] } {
  if (!isCatalogSection(section))
    return {
      next: c,
      errors: [
        `Unknown part of the catalog: ${section}. Use ${CATALOG_SECTIONS.join(', ')}`,
      ],
    };
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    return { next: c, errors: ['Nothing to change'] };
  const errors: string[] = [];
  const changes: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(patch as Record<string, unknown>)) {
    if (key === 'note') continue;
    const spec = CATALOG_SPECS[section][key];
    if (!spec) {
      errors.push(`Unknown field: ${key}`);
      continue;
    }
    const r = checkField(spec, v);
    if ('error' in r) errors.push(r.error);
    else changes[key] = r.value;
  }
  if (!errors.length && !Object.keys(changes).length)
    errors.push('Nothing to change');
  if (errors.length) return { next: c, errors };
  const next = structuredClone(c) as PlanCatalog;
  if (section === 'starter' || section === 'standard' || section === 'custom')
    Object.assign(next.plans[section], changes);
  else Object.assign(next[section], changes);
  return { next, errors: validateCatalog(next) };
}

/** A stored catalog over the defaults: fields added later get their default values, bad types are dropped. */
export function normalizeCatalog(raw: unknown): PlanCatalog {
  let src = raw;
  if (typeof src === 'string') {
    try {
      src = JSON.parse(src);
    } catch {
      src = null;
    }
  }
  const next = structuredClone(DEFAULT_CATALOG) as PlanCatalog;
  const stored = (src && typeof src === 'object' ? src : {}) as Record<
    string,
    any
  >;
  for (const s of CATALOG_SECTIONS) {
    const from =
      isFixedTier(s) || s === 'custom' ? stored.plans?.[s] : stored[s];
    if (!from || typeof from !== 'object') continue;
    const into = sectionOf(next, s);
    for (const [key, spec] of Object.entries(CATALOG_SPECS[s])) {
      const r = checkField(spec, from[key]);
      if (!('error' in r)) into[key] = r.value;
    }
  }
  return next;
}

/** What the app needs: everything except our own costs. */
export function publicCatalog(c: PlanCatalog) {
  const { plans, yearly, topup, trial } = c;
  return { plans, yearly, topup, trial };
}
