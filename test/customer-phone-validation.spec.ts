import { describe, expect, it } from 'vitest';
import { isValidCustomerPhone } from '../src/customers/dto/customer-phone.validator.js';

describe('Customer Phone Number Validation', () => {
  describe('Standard 10-digit numbers (Any country / Non-specific to India)', () => {
    it('accepts valid 10-digit numbers regardless of leading digit', () => {
      // Indian mobile numbers starting with 6-9
      expect(isValidCustomerPhone('9876543210')).toBe(true);
      expect(isValidCustomerPhone('7043333359')).toBe(true);
      expect(isValidCustomerPhone('8123456789')).toBe(true);
      expect(isValidCustomerPhone('6123456789')).toBe(true);

      // US / International 10-digit numbers starting with 2-5
      expect(isValidCustomerPhone('2025550123')).toBe(true);
      expect(isValidCustomerPhone('4155552671')).toBe(true);
      expect(isValidCustomerPhone('3125550199')).toBe(true);
      expect(isValidCustomerPhone('5551234567')).toBe(true);
    });

    it('accepts 10-digit numbers with spaces, hyphens, and parentheses', () => {
      expect(isValidCustomerPhone('98765 43210')).toBe(true);
      expect(isValidCustomerPhone('(202) 555-0123')).toBe(true);
      expect(isValidCustomerPhone('704-333-3359')).toBe(true);
    });
  });

  describe('Country-wise international formats', () => {
    it('accepts international numbers with + country code', () => {
      // India (+91)
      expect(isValidCustomerPhone('+919876543210')).toBe(true);
      expect(isValidCustomerPhone('+91 98765 43210')).toBe(true);

      // US / Canada (+1)
      expect(isValidCustomerPhone('+1 202 555 0123')).toBe(true);
      expect(isValidCustomerPhone('+1 (415) 555-2671')).toBe(true);

      // UK (+44)
      expect(isValidCustomerPhone('+44 7911 123456')).toBe(true);

      // UAE (+971)
      expect(isValidCustomerPhone('+971 50 123 4567')).toBe(true);

      // Australia (+61)
      expect(isValidCustomerPhone('+61 412 345 678')).toBe(true);

      // Saudi Arabia (+966)
      expect(isValidCustomerPhone('+966 50 123 4567')).toBe(true);
    });

    it('accepts international numbers with country code without + (11 to 15 digits)', () => {
      expect(isValidCustomerPhone('919876543210')).toBe(true);
      expect(isValidCustomerPhone('12025550123')).toBe(true);
      expect(isValidCustomerPhone('447911123456')).toBe(true);
    });
  });

  describe('Rejection of invalid formats', () => {
    it('strictly rejects numbers with less than 10 digits', () => {
      expect(isValidCustomerPhone('12345')).toBe(false);
      expect(isValidCustomerPhone('1234567')).toBe(false);
      expect(isValidCustomerPhone('12345678')).toBe(false);
      expect(isValidCustomerPhone('123456789')).toBe(false);
    });

    it('strictly rejects 11-digit national numbers and invalid Indian phone numbers', () => {
      // 11 digits without + (accidental 11th digit typed)
      expect(isValidCustomerPhone('70433333359')).toBe(false);
      expect(isValidCustomerPhone('98765432101')).toBe(false);
      // +91 followed by 11 digits (13 digits total)
      expect(isValidCustomerPhone('+9170433333359')).toBe(false);
      expect(isValidCustomerPhone('+91 70433 333359')).toBe(false);
      // Indian mobile numbers starting with < 6
      expect(isValidCustomerPhone('+911234567890')).toBe(false);
      expect(isValidCustomerPhone('+915234567890')).toBe(false);
    });

    it('strictly rejects numbers with more than 15 digits', () => {
      expect(isValidCustomerPhone('1234567890123456')).toBe(false);
      expect(isValidCustomerPhone('+91987654321099999')).toBe(false);
    });

    it('strictly rejects non-numeric/invalid characters', () => {
      expect(isValidCustomerPhone('abcdefghij')).toBe(false);
      expect(isValidCustomerPhone('98765abcde')).toBe(false);
      expect(isValidCustomerPhone('+0123456789')).toBe(false);
      expect(isValidCustomerPhone('')).toBe(false);
      expect(isValidCustomerPhone(null)).toBe(false);
    });
  });
});

describe('Customer mobile number is optional', () => {
  it('accepts a customer without a mobile number, or with an empty one, but not a bad one', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { CreateCustomerDto } = await import('../src/customers/dto/create-customer.dto.js');
    const { UpdateCustomerDto } = await import('../src/customers/dto/update-customer.dto.js');
    const base = { name: 'Haresh', notificationChannel: 'whatsapp' };
    expect(await validate(plainToInstance(CreateCustomerDto, base))).toHaveLength(0);
    expect(await validate(plainToInstance(CreateCustomerDto, { ...base, phoneNumber: '' }))).toHaveLength(0);
    expect(await validate(plainToInstance(UpdateCustomerDto, { phoneNumber: '' }))).toHaveLength(0);
    expect(await validate(plainToInstance(CreateCustomerDto, { ...base, phoneNumber: '12345' }))).not.toHaveLength(0);
  });
});
