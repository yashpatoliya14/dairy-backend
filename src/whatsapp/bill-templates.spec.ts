import { describe, expect, it } from 'vitest';
import { localizedBillTemplate } from './bill-templates.js';

const base = {
  customerName: 'Ramesh Patel',
  dairyName: 'Shree Dairy',
  distributorName: 'Haresh',
  distributorPhone: '9876543210',
};

describe('localizedBillTemplate', () => {
  it('daily: 8 params in template order, Gujarati uses the registered language', () => {
    const t = localizedBillTemplate({
      ...base,
      kind: 'daily',
      lang: 'gu',
      date: '01-12-2026',
      liters: 2.5,
      rate: 60,
      amount: 150,
    });
    expect(t.name).toBe('milk_daily_bill_gu_1');
    expect(t.languageCode).toBe('en');
    expect(t.params).toEqual([
      'Ramesh Patel',
      '01-12-2026',
      '2.5 લિટર',
      '60.00',
      '150.00',
      'Shree Dairy',
      'Haresh',
      '9876543210',
    ]);
  });

  it('monthly: 10 params with previous and total due', () => {
    const t = localizedBillTemplate({
      ...base,
      kind: 'monthly',
      lang: 'en',
      date: 'November 2026',
      liters: 61.5,
      rate: 60,
      amount: 3690,
      previousDue: -200,
      totalDue: 3490,
    });
    expect(t.name).toBe('milk_monthly_bill_en');
    expect(t.params).toEqual([
      'Ramesh Patel',
      'November 2026',
      '61.5 L',
      '60.00',
      '3690.00',
      '-200.00',
      '3490.00',
      'Shree Dairy',
      'Haresh',
      '9876543210',
    ]);
  });

  it('weekly/biweekly: 7 params, every day joined with " | " plus the total, no empty params', () => {
    const days = [
      { date: '29-11', liters: 2, amount: 120 },
      { date: '30-11', liters: 0, amount: 0 },
      { date: '01-12', liters: 2.5, amount: 400 }, // milk + ghee
    ];
    const t = localizedBillTemplate({
      ...base,
      distributorPhone: '',
      kind: 'biweekly',
      lang: 'hi',
      date: '29-11-2026',
      periodTo: '01-12-2026',
      liters: 4.5,
      amount: 520,
      totalDue: 2500,
      days,
    });
    expect(t.name).toBe('milk_biweekly_statement_hi');
    expect(t.languageCode).toBe('hi');
    expect(t.params).toHaveLength(7);
    expect(t.params[3]).toBe(
      '29-11 2 लीटर ₹120.00 | 30-11 - | 01-12 2.5 लीटर ₹400.00 | कुल 4.5 लीटर ₹520.00 · बकाया ₹2500.00',
    );
    expect(t.params[6]).toBe('-');
    expect(
      localizedBillTemplate({
        ...base,
        kind: 'weekly',
        lang: 'en',
        date: 'a',
        periodTo: 'b',
        liters: 7,
        amount: 420,
        totalDue: 420,
      }).params[3],
    ).toBe('Total 7 L ₹420.00 · Due ₹420.00');
  });
});
