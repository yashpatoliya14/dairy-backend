// Razorpay orders and payments; applies paid plans and top-ups.
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@mikro-orm/nestjs';
import { LockMode } from '@mikro-orm/core';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Customer } from '../entities/customer.entity.js';
import { Distributor } from '../entities/distributor.entity.js';
import type { DistributorPlan } from '../entities/distributor-plan.entity.js';
import {
  PlanPayment,
  type PaymentSelection,
} from '../entities/plan-payment.entity.js';
import { planSummary } from '../distributors/plan.js';
import { describePayment } from '../admin/admin-billing.js';
import { dairyOf } from '../guards/jwt-auth.guard.js';
import {
  type PlanSelection,
  applySelection,
  applyTopup,
  parseTopup,
  resetPlan,
  quoteTopup,
  hmacValid,
  parseSelection,
  selectionTerms,
  upgradeQuote,
  signatureValid,
} from './plan-selection.js';

const ORDERS_URL = 'https://api.razorpay.com/v1/orders';

/** Razorpay orders, payment checks, and applying plans and top-ups. */
@Injectable()
export class PaymentsService {
  private readonly log = new Logger('Payments');

  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
    private readonly config: ConfigService,
    @InjectRepository(PlanPayment)
    private readonly payments: EntityRepository<PlanPayment>,
  ) {}

  /** Price for this user: an active plan's unused value is credited, and downgrades are blocked. */
  async quote(userId: string, body: unknown) {
    const d = await this.distributorFor(userId);
    const s = this.selection(body, d.plan!);
    return { selection: s, ...upgradeQuote(d.plan!, s) };
  }

  /** Prices the selection on the server and creates a Razorpay order. */
  async createOrder(userId: string, body: unknown) {
    const d = await this.distributorFor(userId);
    const s = this.selection(body, d.plan!);
    const { keyId, keySecret } = this.keys();
    const q = upgradeQuote(d.plan!, s);
    if (q.blocked) throw new BadRequestException(q.blocked);
    const amount = Math.round(q.payNow * 100); // paise, after the current plan's credit
    if (!Number.isInteger(amount) || amount < 100)
      throw new BadRequestException('Amount must be at least ₹1');
    // These terms are the ones turned on once paid, even if the catalog changes meanwhile.
    const terms = selectionTerms(s);
    const n = await this.payments
      .getEntityManager()
      .count(Customer, { distributor: d, isActive: true });
    if (n > terms.customers)
      throw new BadRequestException(
        `You have ${n} customers but this plan allows ${terms.customers}. Choose a bigger plan.`,
      );

    const receipt = `plan_${Date.now()}`;
    const order = await this.razorpayOrder(keyId, keySecret, {
      amount,
      currency: 'INR',
      receipt,
      notes: {
        did: d.did,
        tier: s.tier,
        periodMonths: String(s.periodMonths),
        credit: String(q.credit),
      },
    });
    await this.saveOrder(order.id, d, amount, { ...s, terms });
    return {
      order_id: order.id,
      amount,
      currency: 'INR',
      key_id: keyId,
      receipt,
      dairy_name: d.dairyName,
    };
  }

  /** Razorpay order for extra messages (catalog price per message), on an active plan or trial. */
  async createTopupOrder(userId: string, body: unknown) {
    const messages = parseTopup(body);
    if (typeof messages === 'string') throw new BadRequestException(messages);
    const { keyId, keySecret } = this.keys();
    const d = await this.distributorFor(userId);
    if (planSummary(d.plan!).status === 'expired')
      throw new BadRequestException(
        'Your plan has ended. Renew it first, then buy extra messages.',
      );
    const { price } = quoteTopup(messages);
    const amount = Math.round(price * 100); // paise
    if (amount < 100)
      throw new BadRequestException('Amount must be at least ₹1');
    const receipt = `topup_${Date.now()}`;
    const order = await this.razorpayOrder(keyId, keySecret, {
      amount,
      currency: 'INR',
      receipt,
      notes: { did: d.did, topup: String(messages) },
    });
    await this.saveOrder(order.id, d, amount, { topup: messages });
    return {
      order_id: order.id,
      amount,
      currency: 'INR',
      key_id: keyId,
      receipt,
      dairy_name: d.dairyName,
      messages,
    };
  }

  /** This account's purchases (plans and extra messages), newest first. Never another account's. */
  async history(userId: string, page = 1, pageSize = 20) {
    const d = await this.distributorFor(userId);
    const size = Math.min(Math.max(Number(pageSize) || 20, 1), 100);
    const p = Math.max(Number(page) || 1, 1);
    const rows = await this.payments.find(
      { distributor: d },
      {
        orderBy: { createdAt: 'desc' },
        limit: size + 1,
        offset: (p - 1) * size,
      },
    );
    const now = new Date();
    return {
      page: p,
      hasMore: rows.length > size,
      items: rows.slice(0, size).map((r) => describePayment(r, now)),
    };
  }

  /** Only the test (dev) server allows a plan reset; the live server never does. */
  private resetAllowed() {
    return (
      this.config.get<string>('APP_ENV') === 'development' ||
      this.config.get<string>('RENDER') === 'true'
    );
  }

  /** Test helper: clears the plan and restarts the free trial, so purchases can be tried again. */
  async resetForTesting(userId: string) {
    if (!this.resetAllowed())
      throw new ForbiddenException(
        'Plan reset is only available on the test server.',
      );
    const d = await this.distributorFor(userId);
    resetPlan(d.plan!);
    await this.distributors.getEntityManager().flush();
    this.log.warn(`Plan reset for testing: did=${d.did}`);
    return { success: true, plan: planSummary(d.plan!) };
  }

  /** Checks the payment signature, then applies the plan or top-up once. */
  async verifyPayment(userId: string, body: any) {
    const orderId = body?.razorpay_order_id;
    const paymentId = body?.razorpay_payment_id;
    const signature = body?.razorpay_signature;
    if (
      ![orderId, paymentId, signature].every(
        (v) => typeof v === 'string' && v.length > 0,
      )
    )
      throw new BadRequestException(
        'razorpay_payment_id, razorpay_order_id and razorpay_signature are required',
      );
    const { keySecret } = this.keys();
    if (!signatureValid(orderId, paymentId, signature, keySecret))
      throw new BadRequestException('Payment signature mismatch');

    const d = await this.distributorFor(userId);
    const paid = await this.markPaid(orderId, paymentId, d.did);
    if (paid) return { success: true, plan: planSummary(paid.plan!) };
    // Already applied (by the webhook or an earlier verify): just return the plan.
    const known = await this.payments.count({ orderId, distributor: d });
    if (!known) throw new BadRequestException('Unknown order');
    await this.distributors.getEntityManager().refresh(d.plan!);
    return { success: true, plan: planSummary(d.plan!) };
  }

  /**
   * Razorpay `order.paid` webhook: turns the plan on even when the app was closed
   * or offline right after paying. Non-2xx makes Razorpay retry for 24h.
   */
  async handleWebhook(
    raw: Buffer | undefined,
    signature: string | undefined,
    body: any,
  ) {
    const secret = this.config.get<string>('RAZORPAY_WEBHOOK_SECRET');
    if (!secret) {
      this.log.error(
        'Razorpay webhook received but RAZORPAY_WEBHOOK_SECRET is not set',
      );
      throw new ServiceUnavailableException('webhook not configured');
    }
    if (
      !raw ||
      typeof signature !== 'string' ||
      !hmacValid(raw, signature, secret)
    )
      throw new BadRequestException('Invalid webhook signature');
    if (body?.event !== 'order.paid') return { ok: true };
    const orderId = body?.payload?.order?.entity?.id;
    const paymentId = body?.payload?.payment?.entity?.id;
    if (typeof orderId !== 'string' || typeof paymentId !== 'string')
      return { ok: true };
    await this.markPaid(orderId, paymentId);
    return { ok: true };
  }

  /**
   * Marks the order paid and applies its plan in one transaction, exactly once.
   * Returns the updated distributor, or null when the order is unknown or already applied.
   */
  private async markPaid(
    orderId: string,
    paymentId: string,
    did?: string,
  ): Promise<Distributor | null> {
    return this.distributors.getEntityManager().transactional(async (em) => {
      // Row lock: verify and the webhook can arrive together; the second sees it paid and skips.
      const payment = await em.findOne(
        PlanPayment,
        {
          orderId,
          status: 'created',
          ...(did ? { distributor: { did } } : {}),
        },
        { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
      );
      if (!payment) return null;
      payment.status = 'paid';
      payment.paymentId = paymentId;
      payment.paidAt = new Date();
      const d = await em.findOneOrFail(
        Distributor,
        { did: payment.distributor.did },
        { refresh: true },
      );
      const sel = payment.selection;
      // Same table and flow for plans and top-ups; a top-up row stores { topup: messages }.
      if (sel.topup) applyTopup(d.plan!, sel.topup);
      else applySelection(d.plan!, sel as PlanSelection);
      await em.flush();
      this.log.log(
        `Plan paid: did=${d.did} order=${orderId} payment=${paymentId} ${sel.topup ? `topup=${sel.topup}` : `tier=${sel.tier}`}`,
      );
      return d;
    });
  }

  /** Parses a plan selection against the catalog or throws 400 (the Custom size the dairy has can always be renewed). */
  private selection(body: unknown, plan: DistributorPlan) {
    const s = parseSelection(body, undefined, plan);
    if (typeof s === 'string') throw new BadRequestException(s);
    return s;
  }

  /** Read keys per request so a missing one fails loudly by name (never by value). */
  private keys() {
    const keyId = this.config.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.config.get<string>('RAZORPAY_KEY_SECRET');
    const missing = [
      !keyId && 'RAZORPAY_KEY_ID',
      !keySecret && 'RAZORPAY_KEY_SECRET',
    ].filter(Boolean);
    if (missing.length) {
      this.log.error(`Razorpay misconfigured: missing ${missing.join(', ')}`);
      throw new InternalServerErrorException('payment provider misconfigured');
    }
    return { keyId: keyId!, keySecret: keySecret! };
  }

  /** Create a Razorpay order. Retries timeouts/5xx twice with backoff; never retries a 4xx. */
  private async razorpayOrder(
    keyId: string,
    keySecret: string,
    payload: object,
  ): Promise<{ id: string }> {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    for (let attempt = 0; ; attempt++) {
      let res: Response | null = null;
      try {
        res = await fetch(ORDERS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (err) {
        this.log.warn(
          `Razorpay order request failed (${(err as Error).name}), attempt ${attempt + 1}`,
        );
      }
      if (res && res.status < 500) {
        const data: any = await res.json().catch(() => ({}));
        if (res.status === 401) {
          this.log.error(
            'Razorpay rejected the API keys (401): check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET',
          );
          throw new InternalServerErrorException(
            'payment provider misconfigured',
          );
        }
        if (!res.ok) {
          const description =
            data?.error?.description ?? 'Payment order was rejected';
          this.log.warn(
            `Razorpay order ${res.status} ${data?.error?.code ?? ''}: ${description}`,
          );
          throw new BadRequestException(description);
        }
        if (!data?.id) {
          this.log.error('Razorpay order response had no id');
          throw new BadGatewayException(
            'Payment provider returned an invalid order',
          );
        }
        return data;
      }
      if (res)
        this.log.warn(`Razorpay order ${res.status}, attempt ${attempt + 1}`);
      if (attempt >= 2)
        throw new ServiceUnavailableException(
          'Payment service is busy, please try again',
        );
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }

  /** The user's distributor, or throws 404. */
  private async distributorFor(userId: string) {
    const d = await this.distributors.findOne(dairyOf(userId));
    if (!d) throw new NotFoundException('Distributor account not found');
    return d;
  }

  /** Saves a new Razorpay order as 'created'; it is applied once paid (markPaid). */
  private async saveOrder(
    orderId: string,
    distributor: Distributor,
    amount: number,
    selection: PaymentSelection,
  ) {
    const em = this.payments.getEntityManager();
    em.persist(
      em.create(PlanPayment, {
        orderId,
        distributor,
        amount,
        selection,
        status: 'created',
      }),
    );
    await em.flush();
  }
}
