import { Inject, Injectable } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import { payerLogos, type Database, type PayerLogo, type PayerLogoContentType } from "@badabhai/db";
import { DATABASE } from "../database/database.module";

/**
 * #3115 — data access for `payer_logos` (migration 0202). One row per company account. The payer
 * id is always the guard principal's, passed in by the service; nothing here reads a request.
 */
@Injectable()
export class PayerLogoRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async find(payerId: string): Promise<PayerLogo | null> {
    const [row] = await this.db
      .select()
      .from(payerLogos)
      .where(eq(payerLogos.payerId, payerId))
      .limit(1);
    return row ?? null;
  }

  /**
   * Insert or replace the company's logo. Returns the key it replaced (null on a first logo or a
   * resend of the same key), so the service can delete the old object after this commits.
   */
  async upsert(
    payerId: string,
    logo: { storageKey: string; contentType: PayerLogoContentType; sizeBytes: number },
  ): Promise<{ replacedKey: string | null }> {
    return this.db.transaction(async (tx) => {
      const [before] = await tx
        .select({ storageKey: payerLogos.storageKey })
        .from(payerLogos)
        .where(eq(payerLogos.payerId, payerId))
        .for("update")
        .limit(1);
      await tx
        .insert(payerLogos)
        .values({ payerId, ...logo })
        .onConflictDoUpdate({
          target: payerLogos.payerId,
          set: { ...logo, updatedAt: sql`now()` },
        });
      const replacedKey =
        before !== undefined && before.storageKey !== logo.storageKey ? before.storageKey : null;
      return { replacedKey };
    });
  }

  /** Remove the company's logo row. Returns the key that was stored, or null if there was none. */
  async remove(payerId: string): Promise<string | null> {
    const [row] = await this.db
      .delete(payerLogos)
      .where(eq(payerLogos.payerId, payerId))
      .returning({ storageKey: payerLogos.storageKey });
    return row?.storageKey ?? null;
  }
}
