import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import { MessageKind, istDayOf, planBlockReason, planSummary, quotaMonthOf } from './plan.js';

@Injectable()
export class PlanService {
  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
  ) {}

  /** Reserve `count` messages from this month's quota or throw a user-facing 403. */
  async consume(did: string, kind: MessageKind, count = 1) {
    const d = await this.distributors.findOneOrFail({ did }, { refresh: true });
    const plan = planSummary(d);
    const reason = planBlockReason(plan, kind, count);
    if (reason) throw new ForbiddenException(reason);

    // Atomic so parallel bulk sends cannot overshoot the quota.
    const month = quotaMonthOf(new Date());
    const used = `(CASE WHEN quota_month = ? THEN quota_used ELSE 0 END + ?)`;
    const rows = await this.distributors.getEntityManager().getConnection().execute(
      `UPDATE distributors SET quota_used = ${used}, quota_month = ? WHERE did = ? AND ${used} <= ? RETURNING quota_used`,
      [month, count, month, did, month, count, plan.quota],
    );
    if (!rows.length)
      throw new ForbiddenException(planBlockReason({ ...plan, used: plan.quota }, kind, count)!);
  }

  async didFor(userId: string) {
    const d = await this.distributors.findOne({ user: { uid: userId } });
    if (!d) throw new ForbiddenException('Distributor account not found');
    return d.did;
  }

  /** Reserve quota for the user's distributor, run the send, refund if it throws. */
  async run<T>(userId: string, kind: MessageKind, count: number, send: () => Promise<T>): Promise<T> {
    const did = await this.didFor(userId);
    await this.consume(did, kind, count);
    let result: T;
    try {
      result = await send();
    } catch (err) {
      await this.refund(did, count);
      throw err;
    }
    await this.countSentToday(did, count);
    return result;
  }

  /** Adds to today's bill-message count shown on the dashboard (daily messages are logged separately). */
  async countSentToday(did: string, count: number) {
    const day = istDayOf(new Date());
    await this.distributors.getEntityManager().getConnection().execute(
      'UPDATE distributors SET sent_day_count = CASE WHEN sent_day = ? THEN sent_day_count ELSE 0 END + ?, sent_day = ? WHERE did = ?',
      [day, count, day, did],
    );
  }

  /** Give back messages that were reserved but failed to send. */
  async refund(did: string, count = 1) {
    await this.distributors.getEntityManager().getConnection().execute(
      'UPDATE distributors SET quota_used = GREATEST(quota_used - ?, 0) WHERE did = ? AND quota_month = ?',
      [count, did, quotaMonthOf(new Date())],
    );
  }
}
