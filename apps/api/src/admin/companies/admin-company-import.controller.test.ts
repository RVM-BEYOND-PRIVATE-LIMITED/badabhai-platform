import { describe, expect, it } from "vitest";
import {
  AdminCompanyImportController,
  type AdminCompanyImportRepository,
  type UnregisteredPayment,
} from "./admin-company-import.controller";

/** #3121 — the never-registered Campus payments list, and its total. */

const payment = (over: Partial<UnregisteredPayment>): UnregisteredPayment => ({
  payment_source_id: "pay_1",
  plan_code: "starter",
  paise: 1_378_800,
  captured_at: "2026-10-01T10:00:00Z",
  batch_id: "11111111-1111-4111-8111-111111111111",
  batch_is_test: false,
  listed_at: "2026-12-07T05:00:00.000Z",
  ...over,
});

describe("AdminCompanyImportController.unregisteredPayments", () => {
  it("lists every payment and totals the real ones only (a test or rehearsal run is not money owed)", async () => {
    const rows = [
      payment({}),
      payment({ payment_source_id: "pay_2", paise: 500_000 }),
      payment({ payment_source_id: "pay_t", paise: 999_999, batch_is_test: true }),
      payment({ payment_source_id: "pay_n", paise: null }),
    ];
    const controller = new AdminCompanyImportController({
      unregisteredPayments: async () => rows,
    } as unknown as AdminCompanyImportRepository);
    const out = await controller.unregisteredPayments();
    expect(out.payments).toHaveLength(4);
    expect(out.total_paise).toBe(1_878_800);
  });
});
