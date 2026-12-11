import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #3178 — THE DEPLOY PREFLIGHT FOR REAL TEAM-INVITE EMAIL.
 *
 * MEMBER_INVITES_ENABLE_REAL now reaches the api (bridged from the production variable, with its
 * MEMBER_INVITE_ACCEPT_URL companion — the pairing #872 asked for). The api refuses to boot when
 * the switch is on and the URL or the email set is missing (`assertMemberInvitesConfig`), and a
 * refused boot is an outage the deploy gate does not roll back, so scripts/deploy/staging-deploy.sh
 * must stop before a container moves.
 *
 * The block is read from the script (comments stripped, so prose cannot satisfy it) and, where a
 * bash is on PATH (always in CI), executed against each combination.
 */
const SCRIPT = readFileSync(join(__dirname, "../../../../scripts/deploy/staging-deploy.sh"), "utf8")
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .join("\n");

const HEAD = 'case "${MEMBER_INVITES_ENABLE_REAL-}" in';
const start = SCRIPT.indexOf(HEAD);
/** The case statement alone, up to its OWN `esac`. */
const BLOCK =
  start < 0 ? "" : SCRIPT.slice(start, SCRIPT.indexOf("\nesac", start) + "\nesac".length);

const HAS_BASH = spawnSync("bash", ["-c", "exit 0"], { encoding: "utf8" }).status === 0;

const URL = "https://payer.example.test/team/accept";
const EMAIL_SET = {
  ZEPTOMAIL_API_URL: "https://api.zeptomail.example/send",
  ZEPTOMAIL_API_TOKEN: "tok-secret-value",
  ZEPTOMAIL_MAIL_AGENT: "agent",
  EMAIL_FROM_ADDRESS: "no-reply@example.test",
};
const NAMES = [
  "MEMBER_INVITES_ENABLE_REAL",
  "MEMBER_INVITE_ACCEPT_URL",
  "EMAIL_PROVIDER",
  ...Object.keys(EMAIL_SET),
];

/** Run the block with the given values; the variable `_bad_flags` is what the script exits on. */
function run(env: Record<string, string | undefined>): { bad: boolean; stdout: string } {
  const exports = Object.entries(env)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
    .join("\n");
  const r = spawnSync(
    "bash",
    [
      "-c",
      `set -e\nunset ${NAMES.join(" ")}\n${exports}\n_bad_flags=0\n${BLOCK}\necho "bad=$_bad_flags"`,
    ],
    { encoding: "utf8" },
  );
  expect(r.status, r.stderr).toBe(0);
  return { bad: /bad=1/.test(r.stdout), stdout: r.stdout };
}

describe("MEMBER_INVITES_ENABLE_REAL — the deploy preflight (#3178)", () => {
  it("carries the case block on the flag, and it fails the job through _bad_flags", () => {
    expect(
      BLOCK,
      "the preflight case on MEMBER_INVITES_ENABLE_REAL is missing or reshaped",
    ).not.toBe("");
    expect(BLOCK).toMatch(/true \| 1\)/);
    expect(BLOCK).toContain("MEMBER_INVITE_ACCEPT_URL");
    expect(BLOCK).toMatch(/_bad_flags=1/);
  });

  it("the flag is in the bridged-boolean grammar check too", () => {
    const list = SCRIPT.slice(SCRIPT.indexOf("BRIDGED_BOOLEAN_FLAGS=("));
    expect(list.slice(0, list.indexOf(")"))).toMatch(/^\s+MEMBER_INVITES_ENABLE_REAL$/m);
  });

  it("never echoes a value — only names", () => {
    expect(BLOCK).not.toMatch(/echo[^\n]*\$\{?_invite_url/);
    expect(BLOCK).not.toMatch(/echo[^\n]*\$\{?MEMBER_INVITE_ACCEPT_URL/);
    expect(BLOCK).not.toMatch(/echo[^\n]*\$\{?_value/);
  });

  it("runs before anything moves (ahead of the GHCR logout trap and the commit check)", () => {
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(SCRIPT.indexOf('_box_commit="$(git rev-parse HEAD)"'));
  });

  describe.skipIf(!HAS_BASH)("executed", () => {
    it.each([
      [
        "armed (true), URL and email set",
        { MEMBER_INVITES_ENABLE_REAL: "true", MEMBER_INVITE_ACCEPT_URL: URL, ...EMAIL_SET },
        false,
      ],
      [
        "armed (1), URL and email set",
        { MEMBER_INVITES_ENABLE_REAL: "1", MEMBER_INVITE_ACCEPT_URL: URL, ...EMAIL_SET },
        false,
      ],
      ["armed, URL unset", { MEMBER_INVITES_ENABLE_REAL: "true", ...EMAIL_SET }, true],
      [
        "armed, URL empty",
        { MEMBER_INVITES_ENABLE_REAL: "true", MEMBER_INVITE_ACCEPT_URL: "", ...EMAIL_SET },
        true,
      ],
      [
        "armed, URL whitespace",
        { MEMBER_INVITES_ENABLE_REAL: "1", MEMBER_INVITE_ACCEPT_URL: "  ", ...EMAIL_SET },
        true,
      ],
      [
        "armed, ZeptoMail token empty",
        {
          MEMBER_INVITES_ENABLE_REAL: "true",
          MEMBER_INVITE_ACCEPT_URL: URL,
          ...EMAIL_SET,
          ZEPTOMAIL_API_TOKEN: "",
        },
        true,
      ],
      [
        "armed on SMTP, URL set (the ZeptoMail set is not asked for)",
        {
          MEMBER_INVITES_ENABLE_REAL: "true",
          MEMBER_INVITE_ACCEPT_URL: URL,
          EMAIL_PROVIDER: "smtp",
        },
        false,
      ],
      ["off, nothing set", { MEMBER_INVITES_ENABLE_REAL: "false" }, false],
      ["empty, nothing set", { MEMBER_INVITES_ENABLE_REAL: "" }, false],
      ["unset entirely", {}, false],
    ] as const)("%s", (_label, env, refused) => {
      const out = run(env);
      expect(out.bad).toBe(refused);
      if (refused) expect(out.stdout).toContain("::error::MEMBER_INVITES_ENABLE_REAL is armed");
      expect(out.stdout).not.toContain(URL);
      expect(out.stdout).not.toContain("tok-secret-value");
    });
  });
});
