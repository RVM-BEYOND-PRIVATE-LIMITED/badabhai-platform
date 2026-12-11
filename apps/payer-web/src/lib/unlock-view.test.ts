import { describe, expect, it } from "vitest";
import type { MaskedResumeResult, RevealResult, UnlockResult } from "./contracts";
import type { RevealView } from "./unlock-view";
import {
  NEUTRAL_CONTACT_MESSAGE,
  NEUTRAL_REVEAL_MESSAGE,
  NEUTRAL_UNLOCK_MESSAGE,
  mapContactLookup,
  mapContactResult,
  mapRevealResult,
  mapUnlockResult,
} from "./unlock-view";

describe("unlock-view (no-oracle, XB-C)", () => {
  it("maps a granted unlock to the granted view", () => {
    const r: UnlockResult = {
      ok: true,
      unlockId: "11111111-1111-4111-8111-111111111111",
      status: "granted",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };
    const v = mapUnlockResult(r);
    expect(v.kind).toBe("granted");
  });

  it("maps the neutral unlock body to the SINGLE unavailable view", () => {
    const v = mapUnlockResult({ status: "unavailable" });
    expect(v).toEqual({ kind: "unavailable", message: NEUTRAL_UNLOCK_MESSAGE });
  });

  it("the neutral view carries no cause-distinguishing field", () => {
    const v = mapUnlockResult({ status: "unavailable" });
    // Only kind + message — nothing that could hint at the deny cause.
    expect(Object.keys(v).sort()).toEqual(["kind", "message"]);
  });

  it("maps a disclosed masked resume to the masked view (initials, no phone)", () => {
    const r: MaskedResumeResult = {
      ok: true,
      disclosureId: "22222222-2222-4222-8222-222222222222",
      status: "disclosed",
      displayInitials: "R***** K.",
      resumeUrl: "https://staging.example/masked.pdf",
      expiresAt: "2026-07-01T00:00:00.000Z",
    };
    const v = mapRevealResult(r);
    expect(v.kind).toBe("masked");
    if (v.kind === "masked") {
      expect(v.displayInitials).toBe("R***** K.");
      // The view shape has no phone/name field at all.
      expect(Object.keys(v).sort()).toEqual([
        "disclosureId",
        "displayInitials",
        "expiresAt",
        "kind",
        "resumeUrl",
      ]);
    }
  });

  it("maps the neutral reveal body to the single unavailable view", () => {
    const v = mapRevealResult({ status: "unavailable" });
    expect(v).toEqual({ kind: "unavailable", message: NEUTRAL_REVEAL_MESSAGE });
  });

  it("#3119 item 5 — a Campus-only success keeps its source and content type", () => {
    const v = mapRevealResult({
      ok: true,
      disclosureId: "22222222-2222-4222-8222-222222222223",
      status: "disclosed",
      resumeUrl: "https://campus.test/signed/own.docx",
      expiresAt: "2026-07-01T00:00:00.000Z",
      source: "campus_own",
      contentType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(v).toEqual({
      kind: "masked",
      disclosureId: "22222222-2222-4222-8222-222222222223",
      displayInitials: undefined,
      resumeUrl: "https://campus.test/signed/own.docx",
      expiresAt: "2026-07-01T00:00:00.000Z",
      source: "campus_own",
      contentType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  });

  it("#3119 item 5 — resume_not_available is its own view with retryable", () => {
    expect(
      mapRevealResult({
        ok: false,
        status: "resume_not_available",
        source: "campus_own",
        retryable: true,
      }),
    ).toEqual({ kind: "not_available", retryable: true });
  });
});

describe("#2747 — what a credit opens: mapContactLookup", () => {
  it("a 404 is `off` — today's opened screen (relay + résumé) stays", () => {
    expect(mapContactLookup({ off: true })).toEqual({ kind: "off" });
  });

  it("the neutral 200 body is `unavailable` — nothing new, no reason", () => {
    expect(mapContactLookup({ status: "unavailable" })).toEqual({ kind: "unavailable" });
  });

  it("success carries the name (null when not given) and number for display", () => {
    expect(
      mapContactLookup({
        ok: true,
        full_name: null,
        phone: "+919876543210",
        opened_at: "2026-11-16T10:00:00.000Z",
      }),
    ).toEqual({
      kind: "contact",
      fullName: null,
      phone: "+919876543210",
      openedAt: "2026-11-16T10:00:00.000Z",
    });
  });
});

describe("contact reveal (LIVE routed handle — NO RAW PHONE, ADR-0010 F-4 / XB-E)", () => {
  it("maps a routed reveal to the routed view — relay handle only, no phone field", () => {
    const r: RevealResult = {
      relay_handle: "relay_abc123opaque",
      channel: "in_app_relay",
      expires_at: "2026-07-01T00:00:00.000Z",
    };
    const v = mapContactResult(r);
    expect(v.kind).toBe("routed");
    if (v.kind === "routed") {
      // The view shape exposes ONLY the opaque relay handle, channel, and expiry —
      // there is structurally NO phone/number/name field that could leak raw PII.
      expect(Object.keys(v).sort()).toEqual(["channel", "expiresAt", "kind", "relayHandle"]);
      // The handle must not look like an Indian phone number / a raw digit run.
      expect(/\+?\d{7,}/.test(v.relayHandle)).toBe(false);
    }
  });

  it("rejects (parse-fails) any reveal wire body that carries a phone-like field", async () => {
    const { revealResultSchema } = await import("./contracts");
    // A wire body smuggling a raw phone is NOT a valid RevealResult — the union only
    // admits the routed handle or the neutral body; extra keys are stripped by Zod and
    // a `phone`-only body matches NEITHER branch.
    const smuggled = revealResultSchema.safeParse({ phone: "+919876543210" });
    expect(smuggled.success).toBe(false);
  });

  it("maps the neutral reveal body to the single unavailable view", () => {
    const v = mapContactResult({ status: "unavailable" });
    expect(v).toEqual({ kind: "unavailable", message: NEUTRAL_CONTACT_MESSAGE });
  });
});

describe("mapRevealResult — the LIVE wire shape (no initials field)", () => {
  it("maps a disclosed result WITHOUT displayInitials (the live wire never carries it)", async () => {
    const { mapRevealResult } = await import("./unlock-view");
    const v = mapRevealResult({
      ok: true,
      disclosureId: "aaaa7777-0000-4000-8000-000000000001",
      status: "disclosed",
      resumeUrl: "https://api.test/signed/masked.pdf",
      expiresAt: "2026-07-20T00:00:00.000Z",
    });
    expect(v.kind).toBe("masked");
    if (v.kind === "masked") {
      expect(v.displayInitials).toBeUndefined();
      expect(v.resumeUrl).toBe("https://api.test/signed/masked.pdf");
    }
  });

  it("MaskedResumeCard renders the neutral 'Masked applicant' fallback (no name/phone)", async () => {
    const { MaskedResumeCard } = await import("../components/unlock/routed-contact-card");
    const tree = MaskedResumeCard({
      view: {
        kind: "masked",
        disclosureId: "aaaa7777-0000-4000-8000-000000000001",
        resumeUrl: "https://api.test/signed/masked.pdf",
        expiresAt: "2026-07-20T00:00:00.000Z",
      },
    });
    const text = JSON.stringify(tree);
    expect(text).toContain("Masked applicant");
    expect(text).not.toMatch(/\+?\d{7,}/); // never a phone-like run
  });

  it("the masked-resume link SAYS it opens a new tab: the external icon, and words in its name", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { MaskedResumeCard } = await import("../components/unlock/routed-contact-card");
    const html = renderToStaticMarkup(
      MaskedResumeCard({
        view: {
          kind: "masked",
          disclosureId: "aaaa7777-0000-4000-8000-000000000001",
          resumeUrl: "https://api.test/signed/masked.pdf",
          expiresAt: "2026-07-20T00:00:00.000Z",
        },
      }),
    );
    const link = html.slice(html.indexOf("<a "), html.indexOf("</a>") + 4);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('<i class="ph-fill ph-arrow-square-out" aria-hidden="true"></i>');
    // The visible label, then the words a screen reader gets for the new tab.
    expect(link.replace(/<[^>]+>/g, "")).toBe("Open masked resume (PDF) (opens in a new tab)");
    expect(link).toContain('<span class="sr-only"> (opens in a new tab)</span>');
    // An icon, never a prose arrow glyph.
    expect(link).not.toMatch(/[→↗]/);
  });

  it("#3119 item 5 — a Campus-only résumé is opened, never described as a masked PDF", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { MaskedResumeCard } = await import("../components/unlock/routed-contact-card");
    const html = renderToStaticMarkup(
      MaskedResumeCard({
        view: {
          kind: "masked",
          disclosureId: "aaaa7777-0000-4000-8000-000000000002",
          resumeUrl: "https://campus.test/signed/own.docx",
          expiresAt: "2026-07-20T00:00:00.000Z",
          source: "campus_own",
          contentType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        },
      }),
    );
    expect(html).toContain("Student’s résumé");
    expect(html).not.toContain("Masked resume.");
    expect(html).toContain("Open résumé (Word)");
    expect(html).not.toContain("Open masked resume (PDF)");
  });

  it("#3119 item 5 — an unavailable Campus résumé says so, and only offers retry when retryable", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { ResumeNotAvailableCard } = await import(
      "../components/unlock/routed-contact-card"
    );
    const retryable = renderToStaticMarkup(ResumeNotAvailableCard({ retryable: true }));
    expect(retryable).toContain("Résumé not available");
    expect(retryable).toContain("Try again later");
    const final = renderToStaticMarkup(ResumeNotAvailableCard({ retryable: false }));
    expect(final).toContain("Résumé not available");
    expect(final).not.toContain("Try again later");
  });
});

describe("withheld-vs-missing display contract (#1581)", () => {
  type MaskedView = Extract<RevealView, { kind: "masked" }>;

  const base: MaskedView = {
    kind: "masked",
    disclosureId: "aaaa7777-0000-4000-8000-000000000001",
    resumeUrl: "https://api.test/signed/masked.pdf",
    expiresAt: "2026-07-20T00:00:00.000Z",
  };

  async function rendered(view: MaskedView): Promise<string> {
    const { MaskedResumeCard } = await import(
      "../components/unlock/routed-contact-card"
    );
    return JSON.stringify(MaskedResumeCard({ view }));
  }

  it("a withheld value and a never-given one render identical layouts", async () => {
    // The backend pins the employer artifact byte-identical for both cases;
    // the client must not add differences. The ONLY legal delta is the
    // candidate line the server itself labels.
    const normalize = (s: string): string =>
      s.replace(/R\*\*\*\*\* K\.|Masked applicant/g, "CAND");
    const withInitials = normalize(
      await rendered({ ...base, displayInitials: "R***** K." }),
    );
    const withoutInitials = normalize(await rendered(base));
    expect(withInitials).toBe(withoutInitials);
  });

  it("names no hidden/withheld/locked affordance and no photo/salary region", async () => {
    const text = await rendered({ ...base, displayInitials: "R***** K." });
    expect(text).not.toMatch(/\bhidden\b/i);
    expect(text).not.toMatch(/\bwithheld\b/i);
    expect(text).not.toMatch(/\blocked\b/i);
    expect(text).not.toMatch(/not disclosed/i);
    expect(text).not.toMatch(/photo/i);
    expect(text).not.toMatch(/salary/i);
    expect(text).not.toContain("••");
    expect(text).not.toContain("Ramesh");
  });

  it("renders the server initials verbatim when the wire carries them", async () => {
    const text = await rendered({ ...base, displayInitials: "R***** K." });
    expect(text).toContain("R***** K.");
  });
});
