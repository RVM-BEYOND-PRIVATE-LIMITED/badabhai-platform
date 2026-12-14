import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { PostingTradesModule } from "../posting-trades/posting-trades.module";
import { CampusLinkModule } from "./campus-link.module";
import { CampusTradesController } from "./campus-trades.controller";
import { CampusTradesModule } from "./campus-trades.module";

const getMeta = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

describe("CampusTradesModule wiring (#3204 B1)", () => {
  it("declares the trades controller and nothing else", () => {
    expect(getMeta("controllers", CampusTradesModule)).toEqual([CampusTradesController]);
  });

  it("imports the guard's module and the posting catalogue's module", () => {
    expect(getMeta("imports", CampusTradesModule)).toEqual(
      expect.arrayContaining([CampusLinkModule, PostingTradesModule]),
    );
  });

  it("adds no edge into CampusLinkModule, which ProfilingModule imports (no cycle)", () => {
    expect(getMeta("imports", CampusLinkModule)).not.toContain(PostingTradesModule);
    expect(getMeta("controllers", CampusLinkModule)).not.toContain(CampusTradesController);
  });

  it("sits behind the Campus guard", () => {
    const guards = getMeta("__guards__", CampusTradesController) as { name?: string }[];
    expect(guards.map((g) => g.name)).toContain("CampusServiceGuard");
  });
});
