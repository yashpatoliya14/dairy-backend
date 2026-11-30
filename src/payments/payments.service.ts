import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import { planSummary } from '../distributors/plan.js';
import { type PlanSelection, applySelection, parseSelection, quoteSelection, signatureValid } from './plan-selection.js';

const ORDERS_URL = 'https://api.razorpay.com/v1/orders';

@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Payments');

  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    private readonly config: ConfigService,
  ) {}

  quote(body: unknown) {
    const s = this.selection(body);
    return { selection: s, ...quoteSelection(s) };
  }

  async createOrder(userId: string, body: unknown) {
    const s = this.selection(body);
    const { keyId, keySecret } = this.keys();
    const d = await this.distributorFor(userId);
    const amount = Math.round(quoteSelection(s).periodPrice * 100); // paise
    if (!Number.isInteger(amount) || amount < 100) throw new BadRequestException('Amount must be at least ₹1');

    const receipt = `plan_${Date.now()}`;
    const order = await this.razorpayOrder(keyId, keySecret, {
      amount,
      currency: 'INR',
      receipt,
      notes: { did: d.did, tier: s.tier, periodMonths: String(s.periodMonths) },
    });
    await this.conn().execute(
      'INSERT INTO plan_payments (order_id, did, amount, selection) VALUES (?, ?, ?, CAST(? AS jsonb))',
      [order.id, d.did, amount, JSON.stringify(s)],
    );
    return { order_id: order.id, amount, currency: 'INR', key_id: keyId, receipt, dairy_name: d.dairyName };
  }

  async verifyPayment(userId: string, body: any) {
    const orderId = body?.razorpay_order_id;
    const paymentId = body?.razorpay_payment_id;
    const signature = body?.razorpay_signature;
    if (![orderId, paymentId, signature].every((v) => typeof v === 'string' && v.length > 0))
      throw new BadRequestException('razorpay_payment_id, razorpay_order_id and razorpay_signature are required');
    const { keySecret } = this.keys();
    if (!signatureValid(orderId, paymentId, signature, keySecret))
      throw new BadRequestException('Payment signature mismatch');

    const d = await this.distributorFor(userId);
    // Only the first successful verify applies the plan; a repeat just returns it.
    const rows = await this.conn().execute(
      `UPDATE plan_payments SET status = 'paid', payment_id = ?, paid_at = now()
       WHERE order_id = ? AND did = ? AND status = 'created' RETURNING selection`,
      [paymentId, orderId, d.did],
    );
    if (rows.length) {
      const s = rows[0].selection as PlanSelection;
      applySelection(d, s);
      await this.distributors.getEntityManager().flush();
      this.log.log(`Plan paid: did=${d.did} order=${orderId} tier=${s.tier}`);
    } else {
      const known = await this.conn().execute('SELECT 1 FROM plan_payments WHERE order_id = ? AND did = ?', [orderId, d.did]);
      if (!known.length) throw new BadRequestException('Unknown order');
    }
    return { success: true, plan: planSummary(d) };
  }

  private selection(body: unknown) {
    const s = parseSelection(body);
    if (typeof s === 'string') throw new BadRequestException(s);
    return s;
  }

  /** Read keys per request so a missing one fails loudly by name (never by value). */
  private keys() {
    const keyId = this.config.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.config.get<string>('RAZORPAY_KEY_SECRET');
    const missing = [!keyId && 'RAZORPAY_KEY_ID', !keySecret && 'RAZORPAY_KEY_SECRET'].filter(Boolean);
    if (missing.length) {
      this.log.error(`Razorpay misconfigured: missing ${missing.join(', ')}`);
      throw new InternalServerErrorException('payment provider misconfigured');
    }
    return { keyId: keyId!, keySecret: keySecret! };
  }

  /** Create a Razorpay order. Retries timeouts/5xx twice with backoff; never retries a 4xx. */
  private async razorpayOrder(keyId: string, keySecret: string, payload: object): Promise<{ id: string }> {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await fetch(ORDERS_URL, {
          method: 'POST',
          headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        this.log.warn(`Razorpay order request failed (${(err as Error).name}), attempt ${attempt + 1}`);
      }
      if (res && res.status < 500) {
        const data: any = await res.json().catch(() => ({}));
        if (res.status === 401) {
          this.log.error('Razorpay rejected the API keys (401): check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET');
          throw new InternalServerErrorException('payment provider misconfigured');
        }
        if (!res.ok) {
          const description = data?.error?.description ?? 'Payment order was rejected';
          this.log.warn(`Razorpay order ${res.status} ${data?.error?.code ?? ''}: ${description}`);
          throw new BadRequestException(description);
        }
        if (!data?.id) {
          this.log.error('Razorpay order response had no id');
          throw new BadGatewayException('Payment provider returned an invalid order');
        }
        return data;
      }
      if (res) this.log.warn(`Razorpay order ${res.status}, attempt ${attempt + 1}`);
      if (attempt >= 2) throw new ServiceUnavailableException('Payment service is busy, please try again');
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }

  private async distributorFor(userId: string) {
    const d = await this.distributors.findOne({ user: { uid: userId } });
    if (!d) throw new NotFoundException('Distributor account not found');
    return d;
  }

  private conn() {
    return this.distributors.getEntityManager().getConnection();
  }
}
