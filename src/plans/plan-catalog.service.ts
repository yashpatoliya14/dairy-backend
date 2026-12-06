import {
  BadRequestException,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@mikro-orm/nestjs';
import { EntityRepository } from '@mikro-orm/postgresql';
import { Distributor } from '../entities/distributor.entity.js';
import {
  DEFAULT_CATALOG,
  currentPlanCatalog,
  setPlanCatalog,
  type PlanCatalog,
} from '../distributors/plan.js';
import {
  applyCatalogPatch,
  normalizeCatalog,
  sectionOf,
  validateCatalog,
  type CatalogSection,
} from './plan-catalog.js';

/** How often the catalog is read again, so a change made through another server process shows up. */
const RELOAD_MS = 60_000;

/**
 * The plan catalog (prices, limits, which plans are offered, yearly discount, extra messages,
 * free trial): one row in plan_catalog, kept in memory for planSummary and pricing.
 */
@Injectable()
export class PlanCatalogService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('PlanCatalog');
  private timer?: ReturnType<typeof setInterval>;
  /** updated_at of the catalog in memory, so an older read never replaces a newer edit. */
  private loadedAt = 0;

  constructor(
    @InjectRepository(Distributor)
    private readonly distributors: EntityRepository<Distributor>,
  ) {}

  async onModuleInit() {
    await this.reload().catch((err) =>
      this.log.error(
        `Plan catalog not loaded, using defaults: ${(err as Error).message}`,
      ),
    );
    this.timer = setInterval(
      () => void this.reload().catch(() => undefined),
      RELOAD_MS,
    );
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  get(): PlanCatalog {
    return currentPlanCatalog();
  }

  private conn() {
    return this.distributors.getEntityManager().getConnection();
  }

  /** Reads the catalog; seeds the launch catalog when the table is empty. */
  async reload() {
    const rows = await this.conn().execute<
      { config: unknown; updated_at: Date | string }[]
    >('SELECT config, updated_at FROM plan_catalog WHERE id = 1');
    if (!rows.length) {
      await this.conn().execute(
        'INSERT INTO plan_catalog (id, config) VALUES (1, CAST(? AS jsonb)) ON CONFLICT (id) DO NOTHING',
        [JSON.stringify(DEFAULT_CATALOG)],
      );
      return this.use(DEFAULT_CATALOG, 0);
    }
    const at = new Date(rows[0].updated_at).getTime();
    if (at < this.loadedAt) return currentPlanCatalog();
    const cat = normalizeCatalog(rows[0].config);
    const errors = validateCatalog(cat);
    if (errors.length) {
      this.log.error(
        `Stored plan catalog is invalid (${errors.join('; ')}); using the launch catalog`,
      );
      return this.use(DEFAULT_CATALOG, at);
    }
    return this.use(cat, at);
  }

  private use(cat: PlanCatalog, at: number) {
    setPlanCatalog(cat);
    this.loadedAt = at;
    return cat;
  }

  /** Change one part of the catalog; validated, saved and audited in one transaction. */
  async update(
    adminUid: string,
    section: string,
    patch: Record<string, unknown>,
    note?: string,
  ) {
    const em = this.distributors.getEntityManager();
    const { next, at } = await em.transactional(async (tx) => {
      const rows = await tx.execute<{ config: unknown }[]>(
        'SELECT config FROM plan_catalog WHERE id = 1 FOR UPDATE',
      );
      const cur = rows.length
        ? normalizeCatalog(rows[0].config)
        : (structuredClone(DEFAULT_CATALOG) as PlanCatalog);
      const { next, errors } = applyCatalogPatch(cur, section, patch);
      if (errors.length) throw new BadRequestException(errors.join('. '));
      const saved = await tx.execute<{ updated_at: Date | string }[]>(
        `INSERT INTO plan_catalog (id, config, updated_at, updated_by) VALUES (1, CAST(? AS jsonb), now(), ?)
         ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config, updated_at = now(), updated_by = EXCLUDED.updated_by
         RETURNING updated_at`,
        [JSON.stringify(next), adminUid],
      );
      const s = section as CatalogSection;
      await tx.execute(
        'INSERT INTO plan_catalog_audit (admin_uid, section, before, after, note) VALUES (?, ?, CAST(? AS jsonb), CAST(? AS jsonb), ?)',
        [
          adminUid,
          s,
          JSON.stringify(sectionOf(cur, s)),
          JSON.stringify(sectionOf(next, s)),
          note?.trim().slice(0, 500) || null,
        ],
      );
      return { next, at: new Date(saved[0].updated_at).getTime() };
    });
    this.use(next, at);
    this.log.log(`Plan catalog ${section} changed by admin ${adminUid}`);
    return next;
  }

  /** The latest catalog changes, newest first, with the admin's name. */
  history(limit = 50) {
    return this.conn().execute(
      `SELECT a.id, a.admin_uid, COALESCE(u.name, u.email) AS admin_name, a.section, a.before, a.after, a.note, a.created_at
       FROM plan_catalog_audit a LEFT JOIN users u ON u.uid = a.admin_uid
       ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
      [limit],
    );
  }
}
