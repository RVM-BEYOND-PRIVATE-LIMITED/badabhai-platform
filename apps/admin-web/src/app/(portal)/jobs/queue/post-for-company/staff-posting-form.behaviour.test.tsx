import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../../../test/hook-harness";
import { postingTradeChoices } from "../../../../../lib/posting-trade-choices";

/**
 * #3274 — the "Post for a company" form, driven through real state changes: the picker reaches
 * `pending` companies and the ones beyond the first page, the draft names its trade, and
 * "Publish now" follows the create only when the API could accept it.
 */
const h = vi.hoisted(() => ({
  harness: null as unknown,
  inFlight: [] as Promise<unknown>[],
  searching: false,
  transitions: 0,
  effects: [] as { run: () => void; deps: unknown[] }[],
  refresh: vi.fn(),
  create: vi.fn(),
  search: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
  useRef: () => ({ current: null }),
  useEffect: (run: () => void, deps: unknown[]) => void h.effects.push({ run, deps }),
  // The form holds two, always in this order: the search's, then the create's.
  useTransition: () => [
    h.transitions++ % 2 === 0 && h.searching,
    (fn: () => Promise<unknown> | void) => {
      const out = fn();
      if (out) h.inFlight.push(out);
    },
  ],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("./actions", () => ({
  createStaffPostingAction: h.create,
  searchPostableCompaniesAction: h.search,
}));
vi.mock("../../[id]/publish-staff-draft-actions", () => ({ publishStaffDraftAction: vi.fn() }));

const { StaffPostingForm } = await import("./staff-posting-form");
const { PublishStaffDraft } = await import("../../[id]/publish-staff-draft");

type El = ReactElement<Record<string, unknown>>;
function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) all(child as ReactNode, match, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as El;
  if (match(el)) out.push(el);
  return all(el.props.children as ReactNode, match, out);
}
const text = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map((n) => text(n as ReactNode)).join("")
      : isValidElement(node)
        ? text((node as El).props.children as ReactNode)
        : "";

const ACME = { id: "6155050c-c91b-4c6e-96a7-8da023f1d2d2", name: "Acme Tools", pending: false };
const FORGE = { id: "7155050c-c91b-4c6e-96a7-8da023f1d2d2", name: "Campus Forge", pending: true };

let searchAvailable = true;
const render = () =>
  (h.harness as HookHarness).render(() =>
    StaffPostingForm({
      companies: [ACME, FORGE],
      moreCompanies: true,
      searchAvailable,
      trades: postingTradeChoices(null),
    }),
  ) as ReactNode;

/** The control inside the label that starts with `label`. */
function field(label: string): El {
  const wrap = all(render(), (el) => el.type === "label" && text(el).startsWith(label));
  expect(wrap, label).toHaveLength(1);
  return all(wrap[0]!, (el) => ["input", "select", "textarea"].includes(String(el.type)))[0]!;
}
const type = (label: string, value: string) =>
  (field(label).props.onChange as (e: unknown) => void)({ target: { value } });
const settle = async () => {
  while (h.inFlight.length > 0) await h.inFlight.shift();
};
const search = async (term: string) => {
  type("Find a company by name", term);
  const button = all(render(), (el) => el.type === "button" && text(el) === "Search")[0]!;
  (button.props.onClick as () => void)();
  await settle();
};
const submit = async () => {
  const form = all(render(), (el) => el.type === "form")[0]!;
  (form.props.onSubmit as (e: unknown) => void)({ preventDefault: () => undefined });
  await settle();
};
const companies = () => all(field("Company"), (el) => el.type === "option").map((o) => text(o));
const publish = () => all(render(), (el) => el.type === PublishStaffDraft)[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.inFlight.length = 0;
  h.searching = false;
  h.transitions = 0;
  h.effects.length = 0;
  searchAvailable = true;
  h.harness = createHookHarness();
  h.create.mockResolvedValue({ ok: true, changed: true, message: "Draft.", postingId: "p-1" });
});

describe("choosing the company", () => {
  it("lists pending companies too, marked as pending", () => {
    expect(companies()).toEqual(["Choose a company", "Acme Tools", "Campus Forge (pending)"]);
  });

  it("chooses none for the operator, so no job goes live under a default name", () => {
    expect(field("Company").props.value).toBe("");
    expect(field("Company").props.required).toBe(true);
  });

  it("fills the published name from the chosen company", () => {
    type("Company", FORGE.id);
    expect(field("Published as").props.value).toBe("Campus Forge");
  });
});

describe("finding a company that is not listed", () => {
  const FOUND = { id: "8155050c-c91b-4c6e-96a7-8da023f1d2d2", name: "Zenith Press", pending: true };

  it("says only the newest are listed, and that the name search finds the rest", () => {
    expect(text(render())).toContain("Only the newest companies are listed below.");
  });

  it("chooses the one company that matches", async () => {
    h.search.mockResolvedValueOnce({ ok: true, companies: [FOUND], more: false });
    await search("  zenith ");
    expect(h.search).toHaveBeenCalledWith("zenith");
    expect(field("Company").props.value).toBe(FOUND.id);
    expect(field("Published as").props.value).toBe("Zenith Press");
  });

  it("makes the operator choose when several match, dropping the earlier choice", async () => {
    type("Company", ACME.id);
    h.search.mockResolvedValueOnce({ ok: true, companies: [FOUND, FORGE], more: false });
    await search("press");
    expect(companies()).toEqual([
      "Choose a company",
      "Zenith Press (pending)",
      "Campus Forge (pending)",
    ]);
    expect(field("Company").props.value).toBe("");
  });

  it("keeps the list and the choice when nothing matches", async () => {
    type("Company", ACME.id);
    h.search.mockResolvedValueOnce({ ok: true, companies: [], more: false });
    await search("nobody");
    expect(text(render())).toContain('No active or pending company matches "nobody".');
    expect(field("Company").props.value).toBe(ACME.id);
    expect(companies()).toContain("Acme Tools");
  });

  it("says when more match than are listed, instead of letting the list look complete", async () => {
    h.search.mockResolvedValueOnce({ ok: true, companies: [FOUND, FORGE], more: true });
    await search("press");
    expect(text(render())).toContain("Only the newest 2 are listed. Search for a more exact name");
  });

  it("takes no choice while a search runs, because its result may replace the choice", () => {
    h.searching = true;
    expect(field("Company").props.disabled).toBe(true);
  });

  it("does not offer a search this environment can't answer", () => {
    searchAvailable = false;
    expect(field("Find a company by name").props.disabled).toBe(true);
    expect(text(render())).toContain("name search is not set up in this environment");
  });

  it("says so when the search gets no answer, instead of crashing the page", async () => {
    h.search.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await search("acme");
    expect(text(render())).toContain("Couldn't reach BadaBhai. Try the search again.");
  });

  it("Enter searches and does not submit the job form", async () => {
    h.search.mockResolvedValueOnce({ ok: true, companies: [FOUND], more: false });
    type("Find a company by name", "zenith");
    const preventDefault = vi.fn();
    (field("Find a company by name").props.onKeyDown as (e: unknown) => void)({
      key: "Enter",
      preventDefault,
    });
    await settle();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(h.search).toHaveBeenCalledWith("zenith");
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("a search and the rest of the form", () => {
  it("can't create a draft while a search may replace the company", async () => {
    type("Company", ACME.id);
    h.searching = true;
    const button = all(render(), (el) => el.type === "button" && el.props.type === "submit")[0]!;
    expect(button.props.disabled).toBe(true);
    await submit();
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("publishing the draft just created", () => {
  it("puts the result after the form, beside Create, and moves focus to it", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    await submit();
    const panel = render() as El;
    const order = (panel.props.children as ReactNode[]).filter(isValidElement) as El[];
    const form = order.findIndex((el) => el.type === "form");
    const card = order.findIndex((el) => el.props.tabIndex === -1);
    expect(form).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(form);
    // The focus effect re-runs for a new job and when it goes live, and for nothing else.
    expect(h.effects.at(-1)!.deps).toEqual(["p-1", false]);
    (publish()!.props.onPublished as () => void)();
    render();
    expect(h.effects.at(-1)!.deps).toEqual(["p-1", true]);
  });

  it("stops saying it is not live once a publish got no clear answer", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    await submit();
    (publish()!.props.onMaybeLive as () => void)();
    const words = text(render());
    expect(words).toContain("may already be live");
    expect(words).toContain("Open the job to check");
    expect(words).not.toContain("not live yet");
  });

  it("keeps the first draft's card when a second create is refused", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    await submit();
    h.create.mockResolvedValueOnce({ ok: false, error: "no" });
    await submit();
    expect(publish()?.props.postingId).toBe("p-1");
  });

  it("sends the trade and then offers Publish now for that draft", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    expect(publish()).toBeUndefined();
    await submit();
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ roleKind: "cnc_turner" }));
    expect(publish()?.props).toMatchObject({ postingId: "p-1", orgLabel: "Acme Tools" });
    expect(text(render())).toContain("It is not live yet");
  });

  it("without a trade sends none, and explains instead of offering a publish that must fail", async () => {
    type("Company", ACME.id);
    await submit();
    expect(h.create.mock.calls[0]![0]).not.toHaveProperty("roleKind");
    expect(publish()).toBeUndefined();
    expect(text(render())).toContain("The company picks a trade, then publishes it.");
  });

  it("shows the job as live once it is published, and takes the button away", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    await submit();
    (publish()!.props.onPublished as () => void)();
    expect(publish()).toBeUndefined();
    expect(text(render())).toContain("The job is live in the name of Acme Tools.");
    expect(text(render())).toContain("Open the live job");
  });

  it("never re-reads the page: that would spend 50 names of the hourly budget each time", async () => {
    type("Company", ACME.id);
    type("Trade", "cnc_turner");
    await submit();
    (publish()!.props.onPublished as () => void)();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("offers nothing when the create was refused", async () => {
    h.create.mockResolvedValueOnce({ ok: false, error: "no" });
    type("Trade", "cnc_turner");
    await submit();
    expect(publish()).toBeUndefined();
  });
});
