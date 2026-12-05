// Localized bill templates (Meta, UTILITY). Pure so the parameter order is easy to test.

export type BillLang = 'en' | 'hi' | 'gu';
export type BillKind = 'daily' | 'weekly' | 'biweekly' | 'monthly';
export const BILL_LANGS: BillLang[] = ['en', 'hi', 'gu'];
export const BILL_KINDS: BillKind[] = [
  'daily',
  'weekly',
  'biweekly',
  'monthly',
];

// [template name, language it is registered under at Meta]. Some registrations do not match the
// name's suffix (e.g. milk_biweekly_statement_en is registered as 'gu'); Meta needs the registered one.
const TEMPLATES: Record<BillKind, Record<BillLang, [string, string]>> = {
  daily: {
    en: ['milk_daily_bill_en', 'en'],
    hi: ['milk_daily_bill_hi', 'hi'],
    gu: ['milk_daily_bill_gu_1', 'en'],
  },
  weekly: {
    en: ['milk_weekly_statement_en', 'en'],
    hi: ['milk_weekly_statement_hi', 'hi'],
    gu: ['milk_weekly_statement_gu', 'gu'],
  },
  biweekly: {
    en: ['milk_biweekly_statement_en', 'gu'],
    hi: ['milk_biweekly_statement_hi', 'hi'],
    gu: ['milk_biweekly_statement_gu', 'gu'],
  },
  monthly: {
    en: ['milk_monthly_bill_en', 'en'],
    hi: ['milk_monthly_bill_hi', 'en'],
    gu: ['milk_monthly_bill_gu_1', 'gu'],
  },
};

const WORDS: Record<BillLang, { l: string; total: string; due: string }> = {
  en: { l: 'L', total: 'Total', due: 'Due' },
  hi: { l: 'लीटर', total: 'कुल', due: 'बकाया' },
  gu: { l: 'લિટર', total: 'કુલ', due: 'બાકી' },
};

/** One day of a weekly / bi-weekly bill: date label (e.g. "01-12"), liters, amount. */
export interface BillDay {
  date: string;
  liters: number;
  amount: number;
}

export interface LocalizedBillInput {
  kind: BillKind;
  lang: BillLang;
  customerName: string;
  dairyName: string;
  distributorName: string;
  distributorPhone: string;
  /** daily: the day; weekly/biweekly: period start; monthly: month label. */
  date: string;
  periodTo?: string;
  liters: number;
  rate?: number;
  amount: number;
  previousDue?: number;
  totalDue?: number;
  /** weekly/biweekly: each day of the period, joined into {{4}}. */
  days?: BillDay[];
}

/** Amount with 2 decimals.
 */
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
/** Liters without trailing zeros.
 */
const litres = (n: number) => (Math.round(n * 100) / 100).toString();
// Meta rejects empty parameters and ones with newlines, tabs or 5+ spaces in a row.
const clean = (s: string) =>
  s
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {4,}/g, '   ')
    .trim() || '-';

/** Template name and parameters for a bill in the app's language.
 */
export function localizedBillTemplate(b: LocalizedBillInput) {
  const [name, languageCode] = TEMPLATES[b.kind][b.lang];
  const w = WORDS[b.lang];
  const qty = `${litres(b.liters)} ${w.l}`;
  const tail = [b.dairyName, b.distributorName, b.distributorPhone];
  let params: string[];
  if (b.kind === 'daily') {
    params = [
      b.customerName,
      b.date,
      qty,
      money(b.rate ?? 0),
      money(b.amount),
      ...tail,
    ];
  } else if (b.kind === 'monthly') {
    params = [
      b.customerName,
      b.date,
      qty,
      money(b.rate ?? 0),
      money(b.amount),
      money(b.previousDue ?? 0),
      money(b.totalDue ?? 0),
      ...tail,
    ];
  } else {
    // Every day joined with " | " (a parameter cannot hold newlines), then the period total and
    // the balance due, which the template has no other line for.
    const days = (b.days ?? []).map((d) =>
      d.liters === 0 && d.amount === 0
        ? `${d.date} -`
        : `${d.date} ${litres(d.liters)} ${w.l} ₹${money(d.amount)}`,
    );
    days.push(
      `${w.total} ${qty} ₹${money(b.amount)} · ${w.due} ₹${money(b.totalDue ?? 0)}`,
    );
    params = [
      b.customerName,
      b.date,
      b.periodTo ?? b.date,
      days.join(' | '),
      ...tail,
    ];
  }
  return { name, languageCode, params: params.map(clean) };
}
