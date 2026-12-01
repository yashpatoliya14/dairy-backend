// Localized bill templates (Meta, UTILITY). Pure so the parameter order is easy to test.

export type BillLang = 'en' | 'hi' | 'gu';
export type BillKind = 'daily' | 'weekly' | 'biweekly' | 'monthly';
export const BILL_LANGS: BillLang[] = ['en', 'hi', 'gu'];
export const BILL_KINDS: BillKind[] = ['daily', 'weekly', 'biweekly', 'monthly'];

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

const WORDS: Record<BillLang, { l: string; milk: string; amount: string; due: string }> = {
  en: { l: 'L', milk: 'milk', amount: 'Amount', due: 'Total due' },
  hi: { l: 'लीटर', milk: 'दूध', amount: 'राशि', due: 'कुल बकाया' },
  gu: { l: 'લિટર', milk: 'દૂધ', amount: 'રકમ', due: 'કુલ બાકી' },
};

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
}

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const litres = (n: number) => (Math.round(n * 100) / 100).toString();
// Meta rejects empty parameters and ones with newlines, tabs or 5+ spaces in a row.
const clean = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim() || '-';

export function localizedBillTemplate(b: LocalizedBillInput) {
  const [name, languageCode] = TEMPLATES[b.kind][b.lang];
  const w = WORDS[b.lang];
  const qty = `${litres(b.liters)} ${w.l}`;
  const tail = [b.dairyName, b.distributorName, b.distributorPhone];
  let params: string[];
  if (b.kind === 'daily') {
    params = [b.customerName, b.date, qty, money(b.rate ?? 0), money(b.amount), ...tail];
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
    const summary = b.lang === 'en'
      ? `${qty} ${w.milk} · ${w.amount} ₹${money(b.amount)} · ${w.due} ₹${money(b.totalDue ?? 0)}`
      : `${w.milk} ${qty} · ${w.amount} ₹${money(b.amount)} · ${w.due} ₹${money(b.totalDue ?? 0)}`;
    params = [b.customerName, b.date, b.periodTo ?? b.date, summary, ...tail];
  }
  return { name, languageCode, params: params.map(clean) };
}
