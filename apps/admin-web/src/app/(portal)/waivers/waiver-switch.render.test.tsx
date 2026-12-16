import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { istDayOf } from "../../../lib/ist-day";

/**
 * #2992 — the end-date field is offered only when SETTING a waiver; clearing one never carries
 * a date. The note says an empty field runs until cleared and that the API switch gates dates.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("./actions", () => ({ setWaiverAction: vi.fn() }));
vi.mock("../../../components/dialog", () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));

const { WaiverSwitch } = await import("./waiver-switch");

const COMPANY = "6155050c-c91b-4c6e-96a7-8da023f1d2d2";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-20T05:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the waiver switch as a slim band (UI revamp P3a)", () => {
  it("is a panel with the band's class, its state and button beside its title", () => {
    const html = renderToStaticMarkup(
      <WaiverSwitch scope="company" companyId="c-1" active={true} setBy="Asha Ops" />,
    );
    expect(html).toContain('<section class="panel waiver-switch"');
    expect(html).toContain("<strong>On</strong> · set by Asha Ops");
    expect(html).toContain(">Clear the waiver</button>");
  });
});

describe("the waiver switch's end date", () => {
  it("shows an optional date input when setting, with today in India as the floor", () => {
    const html = renderToStaticMarkup(
      <WaiverSwitch scope="company" companyId={COMPANY} active={false} />,
    );
    expect(html).toContain("Ends on (optional)");
    expect(html).toContain('type="date"');
    expect(html).toContain(`min="${istDayOf()}"`);
    expect(html).toContain("Leave it empty to run until cleared");
    expect(html).toContain("end-date switch");
  });

  it("does not offer a date when clearing", () => {
    const html = renderToStaticMarkup(
      <WaiverSwitch scope="company" companyId={COMPANY} active={true} />,
    );
    expect(html).not.toContain("Ends on");
    expect(html).not.toContain('type="date"');
  });
});
