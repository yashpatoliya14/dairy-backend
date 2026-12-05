import { describe, expect, it, vi } from 'vitest';
import { SettingsService, isQrImage } from './settings.service.js';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** Service over an in-memory "distributors.payment_qr" column, one row per account. */
function setup() {
  const qr = new Map<string, string | null>();
  const execute = vi.fn(async (sql: string, params: any[]) => {
    if (sql.startsWith('SELECT'))
      return [{ payment_qr: qr.get(params[0]) ?? null }];
    qr.set(params[1], params[0]);
    return [];
  });
  const users = { findOne: vi.fn(async ({ uid }: any) => ({ uid })) };
  const distributors = {
    findOne: vi.fn(async ({ user }: any) => ({ did: `d-${user.uid}` })),
    getEntityManager: () => ({ getConnection: () => ({ execute }) }),
  };
  const service = new SettingsService(
    {} as any,
    distributors as any,
    users as any,
  );
  return { service, qr };
}

describe('payment QR', () => {
  it('accepts only PNG or JPEG bytes', () => {
    expect(isQrImage(PNG)).toBe(true);
    expect(isQrImage(JPEG)).toBe(true);
    expect(isQrImage(Buffer.from('hello world'))).toBe(false);
  });

  it('is saved per account: another account never sees it', async () => {
    const { service } = setup();
    await service.setPaymentQr('alice', PNG.toString('base64'));
    expect((await service.getPaymentQr('alice')).image).toBe(
      PNG.toString('base64'),
    );
    expect((await service.getPaymentQr('bob')).image).toBeNull();
  });

  it('can be replaced and removed', async () => {
    const { service } = setup();
    await service.setPaymentQr('alice', PNG.toString('base64'));
    await service.setPaymentQr('alice', JPEG.toString('base64'));
    expect((await service.getPaymentQr('alice')).image).toBe(
      JPEG.toString('base64'),
    );
    await service.setPaymentQr('alice', null);
    expect((await service.getPaymentQr('alice')).image).toBeNull();
  });

  it('rejects files that are not images and oversized photos', async () => {
    const { service } = setup();
    await expect(
      service.setPaymentQr(
        'alice',
        Buffer.from('not an image').toString('base64'),
      ),
    ).rejects.toThrow(/PNG or JPEG/);
    await expect(service.setPaymentQr('alice', 42)).rejects.toThrow(/base64/);
    const huge = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    await expect(
      service.setPaymentQr('alice', huge.toString('base64')),
    ).rejects.toThrow(/too large/);
  });
});
