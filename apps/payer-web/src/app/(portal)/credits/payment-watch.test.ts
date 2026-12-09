import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The watch's server action: the API is not reached from these tests.
vi.mock("./actions", () => ({ checkCreditOrderAction: vi.fn() }));

const {
  GIVE_UP_MS,
  RESUME_WINDOW_MS,
  checkingLine,
  endLine,
  nextCheckDelay,
  readStoredWatch,
  runOrderWatch,
  storeWatch,
} = await import("./payment-watch");
const {
  CHECKOUT_CHECKING,
  CHECKOUT_FAILED_CHECKING,
  CHECKOUT_HELD,
  CHECKOUT_NOT_CONFIRMED,
  CHECKOUT_NOT_FINISHED,
} = await import("../../../lib/checkout-messages");

/**
 * Play launch PL-K20 (P-05, P-06, P-17, P-18) — after the payment window, the Credits page WATCHES
 * the order and says what happened only when the API knows. These pin the schedule (3 s for a
 * minute, then 10 s, for five minutes), the four endings, that an unreadable answer is never
 * "not paid", and the resume-after-reload store.
 */

const T0 = 1_000_000;
const ORDER = {
  orderId: "order_w1",
  credits: 50,
  balanceBefore: 10,
  reason: "closed" as const,
  startedAt: T0,
};

/** A key-value store standing in for localStorage. */
function memoryStore() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("nextCheckDelay — every 3 s for the first minute, then every 10 s, for five minutes", () => {
  it("follows the schedule and stops at five minutes", () => {
    expect(nextCheckDelay(0)).toBe(3_000);
    expect(nextCheckDelay(59_999)).toBe(3_000);
    expect(nextCheckDelay(60_000)).toBe(10_000);
    expect(nextCheckDelay(GIVE_UP_MS - 1)).toBe(10_000);
    expect(nextCheckDelay(GIVE_UP_MS)).toBeNull();
  });
});

describe("the lines — never 'not charged', never a promise of credits a person holds", () => {
  it("says it is checking while the watch runs; a failed try says so and still checks", () => {
    expect(checkingLine("closed")).toBe(CHECKOUT_CHECKING);
    expect(checkingLine("unconfirmed")).toBe(CHECKOUT_CHECKING);
    expect(checkingLine("failed")).toBe(CHECKOUT_FAILED_CHECKING);
  });

  it("each ending has its own line", () => {
    expect(endLine({ state: "held" }).text).toBe(CHECKOUT_HELD);
    expect(endLine({ state: "timeout", reason: "closed" }).text).toBe(CHECKOUT_NOT_FINISHED);
    expect(endLine({ state: "timeout", reason: "failed" }).text).toBe(CHECKOUT_NOT_FINISHED);
    expect(endLine({ state: "timeout", reason: "unconfirmed" }).text).toBe(CHECKOUT_NOT_CONFIRMED);
  });

  it("no line says the company was not charged, and the unsettled ones warn off a second payment", () => {
    const all = [
      CHECKOUT_CHECKING,
      CHECKOUT_FAILED_CHECKING,
      CHECKOUT_HELD,
      CHECKOUT_NOT_CONFIRMED,
      CHECKOUT_NOT_FINISHED,
    ];
    for (const line of all) expect(line).not.toMatch(/haven't been charged|not been charged/i);
    for (const line of [CHECKOUT_HELD, CHECKOUT_NOT_CONFIRMED, CHECKOUT_NOT_FINISHED]) {
      expect(line).toMatch(/don't (need to )?pay again/i);
    }
    expect(CHECKOUT_HELD).not.toMatch(/automatically/i);
  });
});

describe("runOrderWatch — asks the API until it knows, for five minutes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("checks AT ONCE (a UPI payment may be in already) and ends on paid with the server's figures", async () => {
    const check = vi.fn().mockResolvedValue({ state: "paid", credits: 50, balance: 60 });
    const onEnd = vi.fn();
    runOrderWatch(ORDER, onEnd, check, () => T0);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledWith({ orderId: "order_w1", credits: 50, balanceBefore: 10 });
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ state: "paid", credits: 50, balance: 60 });
  });

  it("keeps checking while pending, on the schedule, then ends on what the API says", async () => {
    let now = T0;
    const check = vi
      .fn()
      .mockResolvedValueOnce({ state: "pending" })
      .mockResolvedValueOnce({ state: "pending" })
      .mockResolvedValueOnce({ state: "held" });
    const onEnd = vi.fn();
    runOrderWatch(ORDER, onEnd, check, () => now);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);
    now += 3_000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(check).toHaveBeenCalledTimes(2);
    now += 3_000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(check).toHaveBeenCalledTimes(3);
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ state: "held" });
  });

  it("an answer that could not be read is never 'not paid': it keeps checking", async () => {
    let now = T0;
    const check = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ state: "paid", credits: 50, balance: 60 });
    const onEnd = vi.fn();
    runOrderWatch(ORDER, onEnd, check, () => now);
    await vi.advanceTimersByTimeAsync(0);
    expect(onEnd).not.toHaveBeenCalled();
    now += 3_000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ state: "paid", credits: 50, balance: 60 });
  });

  it("five minutes of pending ends as a timeout carrying why the watch began", async () => {
    let now = T0;
    const check = vi.fn().mockResolvedValue({ state: "pending" });
    const onEnd = vi.fn();
    runOrderWatch({ ...ORDER, reason: "unconfirmed" }, onEnd, check, () => now);
    for (let i = 0; i < 400 && onEnd.mock.calls.length === 0; i += 1) {
      now += 1_000;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ state: "timeout", reason: "unconfirmed" });
    // 1 at once + 20 at 3 s (the first minute) + 24 at 10 s (the next four) ≈ 45 reads, not 300.
    expect(check.mock.calls.length).toBeGreaterThan(30);
    expect(check.mock.calls.length).toBeLessThan(60);
  });

  it("a stopped watch never ends and never checks again", async () => {
    let now = T0;
    const check = vi.fn().mockResolvedValue({ state: "pending" });
    const onEnd = vi.fn();
    const stop = runOrderWatch(ORDER, onEnd, check, () => now);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    now += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("the balance fallback is only offered when the page read a balance", async () => {
    const check = vi.fn().mockResolvedValue({ state: "held" });
    const { balanceBefore: _drop, ...noBalance } = ORDER;
    runOrderWatch(noBalance, vi.fn(), check, () => T0);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledWith({ orderId: "order_w1", credits: 50 });
  });
});

describe("the resume store — a reload picks the watch up again for 30 minutes", () => {
  it("stores, reads back and forgets the watched order", () => {
    const store = memoryStore();
    storeWatch(ORDER, store);
    expect(readStoredWatch(T0 + 1_000, store)).toEqual(ORDER);
    storeWatch(null, store);
    expect(readStoredWatch(T0 + 1_000, store)).toBeNull();
  });

  it("holds only the opaque order id, the credits, the balance before, why and when", () => {
    const store = memoryStore();
    storeWatch(ORDER, store);
    const [stored] = [...store.map.values()];
    expect(Object.keys(JSON.parse(stored!)).sort()).toEqual(
      ["balanceBefore", "credits", "orderId", "reason", "startedAt"].sort(),
    );
  });

  it("a watch older than 30 minutes is dropped, not resumed", () => {
    const store = memoryStore();
    storeWatch(ORDER, store);
    expect(readStoredWatch(T0 + RESUME_WINDOW_MS, store)).toBeNull();
    expect(store.map.size).toBe(0);
  });

  it("a damaged or foreign entry is dropped, never trusted", () => {
    const store = memoryStore();
    for (const bad of [
      "not json",
      JSON.stringify({ ...ORDER, credits: 0 }),
      JSON.stringify({ ...ORDER, orderId: "" }),
      JSON.stringify({ ...ORDER, reason: "paid" }),
      JSON.stringify({ ...ORDER, startedAt: T0 + 5_000 }), // from the future
    ]) {
      store.map.set("bb.payer.creditOrderWatch", bad);
      expect(readStoredWatch(T0, store), bad).toBeNull();
      expect(store.map.size, bad).toBe(0);
    }
  });

  it("a store that refuses (a private window) loses only the resume", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => storeWatch(ORDER, refusing)).not.toThrow();
    expect(readStoredWatch(T0, refusing)).toBeNull();
  });
});
