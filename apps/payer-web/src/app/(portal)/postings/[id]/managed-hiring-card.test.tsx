import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import type { ManagedHiringQuote } from "../../../../lib/managed-hiring";
import { Button } from "../../../../components/ds";
import { NETWORK_ERROR_MESSAGE } from "../../../../lib/api-error-messages";

/**
 * The Managed Hiring card (#2751) when the connection drops: a Server Action's promise REJECTS
 * (`TypeError: Failed to fetch`) instead of answering `{ ok: false }`. The card must take the same
 * path as a refused answer — the button frees and the reason shows — never a button busy for good
 * or an uncaught error. A dropped prepare never opens the payment window.
 *
 * Node env, no DOM: `useState` is injected by call order (busy, error, outcome, asked) and the
 * component function is called directly; the DS `Button`s are found by type. Refs live as long as
 * one test (one mounted card, re-rendered by each `render`), as React keeps them.
 */

const buyManagedHiringAction = vi.fn();
const requestCallbackAction = vi.fn();
vi.mock("./managed-hiring-actions", () => ({
  buyManagedHiringAction: (input: unknown) => buyManagedHiringAction(input),
  requestCallbackAction: (id: unknown) => requestCallbackAction(id),
}));
const payInCheckout = vi.fn();
vi.mock("../../credits/pay-in-checkout", () => ({
  payInCheckout: (...a: unknown[]) => payInCheckout(...a),
  checkoutOutcomeLine: () => ({ tone: "neutral", title: "", message: "" }),
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

let stateCursor = 0;
const setters: Array<ReturnType<typeof vi.fn>> = [];
let refs: Array<{ current: unknown }> = [];
let refCursor = 0;
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => {
      const i = stateCursor++;
      const set = vi.fn();
      setters[i] = set;
      return [initial, set];
    },
    useRef: (initial: unknown) => {
      const i = refCursor++;
      refs[i] ??= { current: initial };
      return refs[i];
    },
  };
});

const { ManagedHiringCard } = await import("./managed-hiring-card");

const PRICE = {
  price_inr: 4999,
  taxable_paise: 423_644,
  gst_paise: 76_256,
  round_off_paise: 0,
  total_paise: 499_900,
  gst_rate_bps: 1800,
};
const ORDER_QUOTE: ManagedHiringQuote = {
  job_posting_id: "job-1",
  offer: "order",
  tier: "standard",
  price: PRICE,
  target_count: 10,
  working_days: 7,
  extension_days: 14,
  terms: "Terms apply.",
  open_order: null,
};
const CALLBACK_QUOTE: ManagedHiringQuote = {
  job_posting_id: "job-1",
  offer: "callback",
  vacancy_band: "50+",
  terms: "Terms apply.",
  callback_request_id: null,
};

/** The DS Buttons the card draws, with their handlers. */
function buttons(node: ReactNode, out: Array<{ onClick: () => void }> = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const c of node) buttons(c, out);
    return out;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === Button) out.push(el.props as unknown as { onClick: () => void });
  if (el.props && "children" in el.props) buttons(el.props.children, out);
  return out;
}

function render(quote: ManagedHiringQuote) {
  stateCursor = 0;
  refCursor = 0;
  setters.length = 0;
  return ManagedHiringCard({ jobPostingId: "job-1", quote, order: null }) as ReactElement;
}

beforeEach(() => {
  buyManagedHiringAction.mockReset();
  requestCallbackAction.mockReset();
  payInCheckout.mockReset();
  refresh.mockReset();
  refs = [];
});

describe("ManagedHiringCard — a dropped connection (the action's promise rejects)", () => {
  it("Buy: the button frees and the network line shows; no payment window opens", async () => {
    buyManagedHiringAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const tree = render(ORDER_QUOTE);
    buttons(tree)[0]!.onClick();
    const [setBusy, setError] = setters;
    await vi.waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
    expect(setBusy).toHaveBeenCalledWith(true);
    expect(setError).toHaveBeenLastCalledWith(NETWORK_ERROR_MESSAGE);
    expect(payInCheckout).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("Request a call: the button frees and the network line shows; nothing claims a call is booked", async () => {
    requestCallbackAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const tree = render(CALLBACK_QUOTE);
    buttons(tree)[0]!.onClick();
    const [setBusy, setError, , setAsked] = setters;
    await vi.waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
    expect(setError).toHaveBeenLastCalledWith(NETWORK_ERROR_MESSAGE);
    expect(setAsked).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("ManagedHiringCard — one key per confirmed price, held until a checkout is prepared", () => {
  const CHECKOUT = {
    ok: true,
    checkout: {
      provider_order_id: "order_1",
      key_id: "rzp_test",
      amount: 499_900,
      currency: "INR",
    },
  };
  const keyOf = (call: number) =>
    (buyManagedHiringAction.mock.calls[call]![0] as { idempotencyKey: string }).idempotencyKey;

  /** Press Buy on a fresh render of the same mounted card, and wait for the press to settle. */
  async function buy(quote: ManagedHiringQuote = ORDER_QUOTE) {
    const tree = render(quote);
    buttons(tree)[0]!.onClick();
    const [setBusy] = setters;
    await vi.waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
  }

  it("a retry after NO answer sends the SAME key — the server replays the first attempt", async () => {
    buyManagedHiringAction
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(CHECKOUT);
    await buy();
    await buy();
    expect(buyManagedHiringAction).toHaveBeenCalledTimes(2);
    expect(keyOf(1)).toBe(keyOf(0));
  });

  it("a retry after a failed answer sends the SAME key too", async () => {
    buyManagedHiringAction
      .mockResolvedValueOnce({ ok: false, error: "could not be prepared" })
      .mockResolvedValueOnce({ ok: false, error: "could not be prepared" });
    await buy();
    await buy();
    expect(keyOf(1)).toBe(keyOf(0));
    expect(payInCheckout).not.toHaveBeenCalled();
  });

  it("a NEW price (the quote re-read) is a new request: a fresh key, never the old one", async () => {
    buyManagedHiringAction.mockResolvedValue({ ok: false, error: "could not be prepared" });
    await buy();
    await buy({ ...ORDER_QUOTE, price: { ...PRICE, price_inr: 5999 } });
    expect(keyOf(1)).not.toBe(keyOf(0));
    expect(buyManagedHiringAction.mock.calls[1]![0]).toMatchObject({ expectedPriceInr: 5999 });
  });

  it("a prepared checkout is the key's job done: the next buy mints a fresh one", async () => {
    buyManagedHiringAction.mockResolvedValue(CHECKOUT);
    await buy();
    expect(payInCheckout).toHaveBeenCalledTimes(1);
    await buy();
    expect(keyOf(1)).not.toBe(keyOf(0));
  });
});
