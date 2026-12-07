import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import {
  MessageKind,
  istDayOf,
  planBlockReason,
  planSummary,
  quotaMonthOf,
} from './plan.js';
import { dairyOf } from '../guards/jwt-auth.guard.js';

/** Takes messages off a dairy's balance for each WhatsApp send. */
@Injectable()
export class PlanService {
  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
  ) {}

  /** Take `count` messages off the distributor's balance or throw a user-facing 403. */
  async consume(did: string, kind: MessageKind, count = 1) {
    const d = await this.distributors.findOneOrFail({ did }, { refresh: true });
    const plan = planSummary(d.plan!);
    const reason = planBlockReason(plan, kind, count);
    if (reason) throw new ForbiddenException(reason);

    // Atomic so parallel bulk sends cannot overshoot the balance. Also counts this month's sends (admin dashboard).
    const month = quotaMonthOf(new Date());
    const rows = await this.distributors
      .getEntityManager()
      .getConnection()
      .execute(
        `UPDATE distributor_plans SET updated_at = now(), messages_left = messages_left - ?, messages_used = messages_used + ?,
         sent_month_count = CASE WHEN sent_month = ? THEN sent_month_count ELSE 0 END + ?, sent_month = ?
       WHERE did = ? AND messages_left >= ? RETURNING messages_left`,
        [count, count, month, count, month, did, count],
      );
    if (!rows.length)
      throw new ForbiddenException(
        planBlockReason({ ...plan, left: 0 }, kind, count)!,
      );
  }

  /** Distributor id of a user, or throws 403. */
  async didFor(userId: string) {
    const d = await this.distributors.findOne(dairyOf(userId));
    if (!d) throw new ForbiddenException('Distributor account not found');
    return d.did;
  }

  /** Reserve quota for the user's distributor, run the send, refund if it throws. */
  async run<T>(
    userId: string,
    kind: MessageKind,
    count: number,
    send: () => Promise<T>,
  ): Promise<T> {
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
    await this.distributors
      .getEntityManager()
      .getConnection()
      .execute(
        'UPDATE distributor_plans SET updated_at = now(), sent_day_count = CASE WHEN sent_day = ? THEN sent_day_count ELSE 0 END + ?, sent_day = ? WHERE did = ?',
        [day, count, day, did],
      );
  }

  /** Give back messages that were taken but failed to send. */
  async refund(did: string, count = 1) {
    const month = quotaMonthOf(new Date());
    await this.distributors
      .getEntityManager()
      .getConnection()
      .execute(
        `UPDATE distributor_plans SET updated_at = now(), messages_left = messages_left + ?, messages_used = GREATEST(messages_used - ?, 0),
         sent_month_count = CASE WHEN sent_month = ? THEN GREATEST(sent_month_count - ?, 0) ELSE sent_month_count END
         WHERE did = ?`,
        [count, count, month, count, did],
      );
  }
}
