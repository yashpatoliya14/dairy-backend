import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import axios, { type AxiosAdapter } from 'axios';
import { SendBillMessageRequest } from './whatsapp.dto.js';
import {
  WhatsAppService,
  buildDailyMilkDeliveryParameters,
  buildDailyMilkDeliveryTextMessage,
} from './whatsapp.service.js';

describe('SendBillMessageRequest', () => {
  it('validates monthly requests without requiring daily liters', async () => {
    const dto = plainToInstance(SendBillMessageRequest, {
      to: '919876543210',
      customerName: 'Test Customer',
      type: 'monthly',
      totalLiters: 30,
      ratePerLiter: 60,
      monthlyAmount: 1800,
      useTemplate: true,
    });

    expect(await validate(dto)).toHaveLength(0);
  });

  it('requires total liters for monthly requests', async () => {
    const dto = plainToInstance(SendBillMessageRequest, {
      to: '919876543210',
      customerName: 'Test Customer',
      type: 'monthly',
      ratePerLiter: 60,
    });

    expect((await validate(dto)).map((error) => error.property)).toContain(
      'totalLiters',
    );
  });
});

describe('WhatsAppService.sendBillMessage', () => {
  const requests: Array<{ url?: string; body: Record<string, unknown> }> = [];
  let service: WhatsAppService;
  const mockRepo = {
    findOne: vi.fn(),
    find: vi.fn(),
    persistAndFlush: vi.fn(),
    flush: vi.fn(),
  } as any;

  beforeEach(() => {
    requests.length = 0;
    const config = new ConfigService();
    config.set('WHATSAPP_PHONE_NUMBER_ID', 'test-phone-number-id');
    config.set('WHATSAPP_ACCESS_TOKEN', 'test-access-token');
    config.set('WHATSAPP_DAILY_TEMPLATE_NAME', 'daily_milk_delivery_update');
    config.set(
      'WHATSAPP_MONTHLY_TEMPLATE_NAME',
      'monthly_milk_bill_settlement',
    );
    config.set('WHATSAPP_TEMPLATE_LANGUAGE', 'en_US');

    const adapter: AxiosAdapter = async (request) => {
      requests.push({
        url: request.url,
        body: JSON.parse(String(request.data)) as Record<string, unknown>,
      });
      return {
        data: { messages: [{ id: 'wamid.test' }] },
        status: 200,
        statusText: 'OK',
        headers: {},
        config: request,
      };
    };

    const client = axios.create({ adapter });
    vi.spyOn(axios, 'create').mockReturnValue(client);
    service = new WhatsAppService(
      config,
      mockRepo,
      mockRepo,
      mockRepo,
      mockRepo,
      mockRepo,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Messages-tab daily send uses the new localized daily template', async () => {
    const row = {
      uid: 'u1',
      did: 'd1',
      cid: 'c1',
      name: 'Haresh',
      phoneNumber: '9104152524',
      dairyName: 'Shree Khodiyar Dairy',
      liters: 1,
      price: 70,
    };
    mockRepo.findOne.mockResolvedValue(row);
    mockRepo.getEntityManager = () => ({
      getConnection: () => ({ execute: vi.fn(async () => []) }),
    });
    vi.spyOn(service, 'updateMessageStatus').mockResolvedValue({} as any);

    const res = await service.sendDailyEntry('u1', {
      customerId: 'c1',
      date: '2026-12-02',
      language: 'gu',
    });

    expect(res.success).toBe(true);
    const template = (requests[0].body as any).template;
    expect(template.name).toBe('milk_daily_bill_gu_1');
    expect(template.components[0].parameters[0].text).toBe('Haresh');
  });

  it('logs weekly / bi-weekly / monthly bills by type, skips daily, and never throws', async () => {
    const execute = vi.fn(async () => []);
    mockRepo.getEntityManager = () => ({ getConnection: () => ({ execute }) });
    const result = {
      status: 'SubmittedToProvider',
      messageId: 'wamid.1',
      recipient: 'x',
      formattedMessage: 'bill',
    } as const;

    await service.logBill(
      'u1',
      {
        to: '+91 98765-43210',
        customerName: 'A',
        ratePerLiter: 60,
        type: 'weekly',
      },
      result,
    );
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, params] = execute.mock.calls[0] as unknown as [
      string,
      unknown[],
    ];
    expect(sql).toMatch(/ON CONFLICT \(did, cid, type, entry_date\)/);
    expect(params).toEqual([
      'weekly',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      'bill',
      'wamid.1',
      'u1',
      '9876543210',
    ]);

    await service.logBill(
      'u1',
      {
        to: '919876543210',
        customerName: 'A',
        ratePerLiter: 60,
        type: 'daily',
      },
      result,
    );
    expect(execute).toHaveBeenCalledTimes(1);

    execute.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.logBill(
        'u1',
        {
          to: '919876543210',
          customerName: 'A',
          ratePerLiter: 60,
          type: 'monthly',
        },
        result,
      ),
    ).resolves.toBeUndefined();
  });

  it('sends daily bills using the 9-parameter daily_milk_delivery_update template', async () => {
    const result = await service.sendBillMessage({
      to: '919876543210',
      customerName: 'Test Customer',
      type: 'daily',
      liters: 2,
      ratePerLiter: 60,
      totalAmount: 120,
      date: '23 Oct 2026',
    });

    expect(result.messageId).toBe('wamid.test');
    expect(result.status).toBe('SubmittedToProvider');
    expect(result.recipient).toBe('9198******10');
    expect(requests[0].url).toBe('/test-phone-number-id/messages');
    expect(requests[0].body).toMatchObject({
      type: 'template',
      template: {
        name: 'daily_milk_delivery_update',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Test Customer' },
              { type: 'text', text: '23 Oct 2026' },
              { type: 'text', text: '2.0 L' },
              { type: 'text', text: '60.00' },
              { type: 'text', text: '120.00' },
              { type: 'text', text: '120.00' },
              { type: 'text', text: '0.00' },
              { type: 'text', text: '120.00' },
              { type: 'text', text: 'Dairy Owner (+91 9104152524)' },
            ],
          },
        ],
      },
    });
  });

  it('accepts monthly payload fields using 11-parameter monthly_milk_bill_settlement template', async () => {
    const result = await service.sendBillMessage({
      to: '919876543210',
      customerName: 'Test Customer',
      type: 'monthly',
      totalLiters: 30,
      ratePerLiter: 60,
      monthName: 'October 2026',
      monthlyAmount: 1800,
      totalAmount: 1900,
      previousDue: 100,
      advanceCredit: 0,
      totalDays: 30,
    });

    expect(result.status).toBe('SubmittedToProvider');
    expect(requests[0].body).toMatchObject({
      type: 'template',
      template: {
        name: 'monthly_milk_bill_settlement',
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Test Customer' },
              { type: 'text', text: 'October 2026' },
              { type: 'text', text: '30 Days' },
              { type: 'text', text: '30.0 L' },
              { type: 'text', text: '60.00' },
              { type: 'text', text: '1800.00' },
              { type: 'text', text: '100.00' },
              { type: 'text', text: '0.00' },
              { type: 'text', text: '1900.00' },
              { type: 'text', text: 'Dairy Owner' },
              { type: 'text', text: '+91 9104152524' },
            ],
          },
        ],
      },
    });
    expect(result.formattedMessage).toContain('MILK BILL STATEMENT');
    expect(result.formattedMessage).toContain('NET TOTAL PAYABLE: ₹1900.00');
  });

  it('correctly applies previous month advance credit to monthly bill', async () => {
    requests.length = 0;
    const result = await service.sendBillMessage({
      to: '919876543210',
      customerName: 'Haresh Sambad',
      type: 'monthly',
      totalLiters: 25,
      ratePerLiter: 60,
      monthName: 'November 2026',
      monthlyAmount: 1500,
      totalAmount: 1500,
      previousDue: 0,
      advanceCredit: 300,
      totalDays: 30,
    });

    expect(result.status).toBe('SubmittedToProvider');
    expect(requests[0].body).toMatchObject({
      type: 'template',
      template: {
        name: 'monthly_milk_bill_settlement',
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Haresh Sambad' },
              { type: 'text', text: 'November 2026' },
              { type: 'text', text: '30 Days' },
              { type: 'text', text: '25.0 L' },
              { type: 'text', text: '60.00' },
              { type: 'text', text: '1500.00' },
              { type: 'text', text: '0.00' },
              { type: 'text', text: '300.00' },
              { type: 'text', text: '1200.00' },
              { type: 'text', text: 'Dairy Owner' },
              { type: 'text', text: '+91 9104152524' },
            ],
          },
        ],
      },
    });
    expect(result.formattedMessage).toContain('Advance Credit: -₹300.00');
    expect(result.formattedMessage).toContain('NET TOTAL PAYABLE: ₹1200.00');
  });

  it('binds exact 7 parameters when legacy dairy_milk_bill_update template is requested', async () => {
    requests.length = 0;
    const result = await service.sendBillMessage({
      to: '919876543210',
      customerName: 'Legacy Customer',
      type: 'monthly',
      templateName: 'dairy_milk_bill_update',
      totalLiters: 30,
      ratePerLiter: 60,
      monthName: 'November 2026',
      monthlyAmount: 1800,
      totalAmount: 1800,
      previousDue: 0,
      advanceCredit: 0,
    });

    expect(result.status).toBe('SubmittedToProvider');
    expect(requests[0].body).toMatchObject({
      type: 'template',
      template: {
        name: 'dairy_milk_bill_update',
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Legacy Customer' },
              { type: 'text', text: 'November 2026' },
              { type: 'text', text: '30.0 L' },
              { type: 'text', text: '60.00' },
              { type: 'text', text: '1800.00' },
              { type: 'text', text: 'Dairy Owner' },
              { type: 'text', text: '+91 9104152524' },
            ],
          },
        ],
      },
    });
  });

  it('skips customers with missing or invalid phone numbers in sendBulkDailyEntries', async () => {
    const mockUser = { uid: 'user-1' };
    const mockDistributor = {
      id: 'dist-1',
      user: mockUser,
      dairyName: 'Test Dairy',
    };
    const mockEntries = [
      { customer: { cid: 'c1' }, liters: 2, price: 60, total: 120 },
      { customer: { cid: 'c2' }, liters: 1.5, price: 60, total: 90 },
      { customer: { cid: 'c3' }, liters: 3, price: 60, total: 180 },
    ];
    const mockCustomers = [
      { cid: 'c1', name: 'Alice', phoneNumber: '9876543210' },
      { cid: 'c2', name: 'Bob', phoneNumber: '' }, // missing phone
      { cid: 'c3', name: 'Charlie', phoneNumber: '123' }, // invalid short phone
    ];

    const mockEmInstance: any = {
      persist: vi.fn(),
      flush: vi.fn().mockResolvedValue(undefined),
    };
    mockEmInstance.fork = vi.fn().mockReturnValue(mockEmInstance);

    (service as any).users = { findOne: vi.fn().mockResolvedValue(mockUser) };
    (service as any).distributors = {
      findOne: vi.fn().mockResolvedValue(mockDistributor),
    };
    (service as any).milkEntries = {
      find: vi.fn().mockResolvedValue(mockEntries),
    };
    (service as any).customers = {
      find: vi.fn().mockResolvedValue(mockCustomers),
    };
    (service as any).messageLogs = {
      findOne: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockReturnValue({}),
      getEntityManager: vi.fn().mockReturnValue(mockEmInstance),
    };

    const res = await service.sendBulkDailyEntries('user-1', {
      date: '2026-10-26',
      customerIds: ['c1', 'c2', 'c3'],
    });

    // Only Alice has a valid phone (>= 10 digits) + entry. Bob and Charlie are filtered out upfront.
    expect(res.success).toBe(true);
    expect(res.totalSelected).toBe(3);
    expect(res.eligibleCount).toBe(1);
    expect(res.ineligibleCount).toBe(2);
  });

  it('normalizes 10-digit Indian phone numbers with 91 prefix', async () => {
    const result = await service.sendBillMessage({
      to: '9876543210',
      customerName: 'Test Customer',
      liters: 1,
      ratePerLiter: 60,
    });

    expect(result.status).toBe('SubmittedToProvider');
    expect(requests[0].body).toMatchObject({
      to: '919876543210',
    });
  });

  it('sends free-form text only when explicitly requested', async () => {
    const result = await service.sendBillMessage({
      to: '919876543210',
      customerName: 'Test Customer',
      liters: 1,
      ratePerLiter: 60,
      useTemplate: false,
    });

    expect(result.status).toBe('SubmittedToProvider');
    expect(requests[0].body).toMatchObject({
      type: 'text',
      text: { preview_url: false },
    });
  });

  it('throws BadGatewayException when Meta rejects message with provider error', async () => {
    const error: any = new Error('Request failed with status code 400');
    error.isAxiosError = true;
    error.response = {
      status: 400,
      data: {
        error: {
          message: '(#132001) Template name does not exist in the translation',
          code: 132001,
        },
      },
    };

    vi.spyOn((service as any).httpClient, 'post').mockRejectedValue(error);

    await expect(
      service.sendBillMessage({
        to: '919876543210',
        customerName: 'Test Customer',
        liters: 1,
        ratePerLiter: 60,
      }),
    ).rejects.toThrow('Template name does not exist in the translation');
  });

  it('throws ServiceUnavailableException when WhatsApp config is missing', async () => {
    const emptyConfig = new ConfigService();
    vi.spyOn(emptyConfig, 'get').mockReturnValue(undefined);
    const unconfiguredService = new WhatsAppService(
      emptyConfig,
      mockRepo,
      mockRepo,
      mockRepo,
      mockRepo,
      mockRepo,
    );

    await expect(
      unconfiguredService.sendBillMessage({
        to: '919876543210',
        customerName: 'Test Customer',
        liters: 1,
        ratePerLiter: 60,
      }),
    ).rejects.toThrow('WhatsApp is not configured');
  });

  describe('Bug 3 Consolidation: Central Daily Message Builder', () => {
    it('produces the exact 9 approved parameters in strict order for daily_milk_delivery_update', () => {
      const params = buildDailyMilkDeliveryParameters({
        customerName: 'Ramesh Patel',
        dateStr: '24-Nov-2026',
        session: 'Morning',
        liters: 2.5,
        ratePerLiter: 57.25,
        todayAmount: 143.13,
        monthToDateBill: 1431.25,
        previousDue: 250.0,
        totalPayable: 1681.25,
        distributorName: 'Haresh Dairy',
        distributorPhone: '+91 9104152524',
      });

      expect(params).toHaveLength(9);
      expect(params[0]).toBe('Ramesh Patel'); // Customer Name
      expect(params[1]).toBe('24-Nov-2026 (Morning)'); // Date & Shift
      expect(params[2]).toBe('2.5 L'); // Liters
      expect(params[3]).toBe('57.25'); // Rate
      expect(params[4]).toBe('143.13'); // Today's Amount
      expect(params[5]).toBe('1431.25'); // Month-to-date Bill
      expect(params[6]).toBe('250.00'); // Previous Due
      expect(params[7]).toBe('1681.25'); // Total Payable
      expect(params[8]).toBe('Haresh Dairy (+91 9104152524)'); // Contact
    });

    it('produces structured plain text message matching template fields', () => {
      const text = buildDailyMilkDeliveryTextMessage({
        customerName: 'Suresh Kumar',
        dateStr: '24-Nov-2026',
        liters: 1.0,
        ratePerLiter: 60.0,
        distributorName: 'Dairy Desk',
      });

      expect(text).toContain('DAILY MILK COLLECTION UPDATE');
      expect(text).toContain('Suresh Kumar');
      expect(text).toContain('1.0 L @ ₹60.00/L');
      expect(text).toContain("Today's Amount:* ₹60.00");
      expect(text).toContain('TOTAL AMOUNT TO PAY: ₹60.00');
      expect(text).toContain('Dairy Desk');
    });

    it('enforces daily_milk_delivery_update when legacy or custom templateName is supplied for daily bills', async () => {
      await service.sendBillMessage({
        to: '919876543210',
        customerName: 'Test Customer',
        type: 'daily',
        liters: 2,
        ratePerLiter: 57.25,
        templateName: 'dairy_milk_bill_update', // legacy mismatched template
      });

      // Must be consolidated to 'daily_milk_delivery_update'
      expect(requests[0].body).toMatchObject({
        type: 'template',
        template: {
          name: 'daily_milk_delivery_update',
          language: { code: 'en' },
        },
      });
      const bodyParams = (requests[0].body as any).template.components[0]
        .parameters;
      expect(bodyParams).toHaveLength(9);
    });
  });
});
