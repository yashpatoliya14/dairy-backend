// Per-dairy settings and payment QR storage.
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { randomUUID } from 'node:crypto';
import { Distributor } from '../entities/distributor.entity.js';
import { Settings } from '../entities/settings.entity.js';
import { User } from '../entities/user.entity.js';
import { planSummary } from '../distributors/plan.js';

// Payment QR photos are resized by the app (max 1000px); this leaves plenty of room.
const QR_MAX_BYTES = 3 * 1024 * 1024;

/** True for PNG or JPEG bytes (checked by their file signature). */
export function isQrImage(bytes: Buffer) {
  const png =
    bytes.length > 8 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg =
    bytes.length > 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  return png || jpeg;
}

const DEFAULT_LITERS = 1;
const DEFAULT_PRICE = 0;

/** Reads and saves a dairy's settings and payment QR.
 */
@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(Settings)
    private readonly settings: EntityRepository<Settings>,
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    @InjectRepository(User)
    private readonly users: EntityRepository<User>,
  ) {}

  /** Settings as sent to the app.
   */
  async get(userId: string) {
    const distributor = await this.distributorFor(userId);
    const settings = await this.settingsFor(distributor);
    return {
      ...this.serialize(settings),
      plan: planSummary(distributor.plan!),
    };
  }

  /** Saves changed settings.
   */
  async update(
    userId: string,
    values: {
      defaultLiters?: number;
      defaultPrice?: number;
      otherItemsEnabled?: boolean;
    },
  ) {
    const distributor = await this.distributorFor(userId);
    const settings = await this.settingsFor(distributor);
    if (values.defaultLiters !== undefined)
      settings.defaultLiters = values.defaultLiters;
    if (values.defaultPrice !== undefined)
      settings.defaultPrice = values.defaultPrice;
    if (values.otherItemsEnabled !== undefined)
      settings.otherItemsEnabled = values.otherItemsEnabled;
    await this.settings.getEntityManager().flush();
    return this.serialize(settings);
  }

  /** Settings entity of a user's dairy.
   */
  async valuesFor(userId: string) {
    const distributor = await this.distributorFor(userId);
    return this.settingsFor(distributor);
  }

  /** Settings of a dairy, created with defaults on first use.
   */
  private async settingsFor(distributor: Distributor) {
    const existing = await this.settings.findOne({ distributor });
    if (existing) return existing;
    const created = this.settings.create({
      sid: randomUUID(),
      distributor,
      defaultLiters: DEFAULT_LITERS,
      defaultPrice: DEFAULT_PRICE,
      darkMode: false,
      lightMode: true,
      otherItemsEnabled: false,
    });
    this.settings.getEntityManager().persist(created);
    await this.settings.getEntityManager().flush();
    return created;
  }

  /** This account's payment QR (base64 PNG/JPEG), or null. Kept out of GET /settings to keep it light. */
  async getPaymentQr(userId: string) {
    const d = await this.distributorFor(userId);
    const rows = await this.conn().execute<
      Array<{ payment_qr: string | null }>
    >('SELECT payment_qr FROM distributors WHERE did = ?', [d.did]);
    return { image: rows[0]?.payment_qr ?? null };
  }

  /** Saves (image: base64 PNG/JPEG) or removes (image: null) this account's payment QR. */
  async setPaymentQr(userId: string, image: unknown) {
    const d = await this.distributorFor(userId);
    let value: string | null = null;
    if (image !== null && image !== undefined && image !== '') {
      if (typeof image !== 'string')
        throw new BadRequestException('image must be a base64 PNG or JPEG');
      const bytes = Buffer.from(image, 'base64');
      if (bytes.length > QR_MAX_BYTES)
        throw new BadRequestException('QR image is too large (max 3 MB)');
      if (!isQrImage(bytes))
        throw new BadRequestException('QR image must be a PNG or JPEG photo');
      value = bytes.toString('base64');
    }
    await this.conn().execute(
      'UPDATE distributors SET updated_at = now(), payment_qr = ? WHERE did = ?',
      [value, d.did],
    );
    return { image: value };
  }

  /** Raw SQL connection.
   */
  private conn() {
    return this.distributors.getEntityManager().getConnection();
  }

  /** The user's distributor, or throws 404.
   */
  private async distributorFor(userId: string) {
    const user = await this.users.findOne({ uid: userId });
    const distributor = user ? await this.distributors.findOne({ user }) : null;
    if (!distributor)
      throw new NotFoundException('Distributor account not found');
    return distributor;
  }

  /** Settings as sent to the app.
   */
  private serialize(settings: Settings) {
    return {
      defaultLiters: settings.defaultLiters,
      defaultPrice: settings.defaultPrice,
      otherItemsEnabled: settings.otherItemsEnabled === true,
    };
  }
}
