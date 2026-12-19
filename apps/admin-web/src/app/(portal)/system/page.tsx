import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "../../../lib/auth";
import { isAssignedScope } from "../../../lib/auth/scope";
import { can } from "../../../lib/auth/capabilities";
import { getHealth } from "../../../lib/events";
import { getKillSwitchStatus } from "../../../lib/entities";
import { healthGroups } from "../../../lib/health";
import { StatusPill } from "../../../components/status-pill";
import { PageHeader } from "../../../components/page-header";
import { InfoPopover } from "../../../components/info-popover";
import { ACTION_ICON, Icon } from "@badabhai/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "System" };

/** Switch state → tone. `live` is only good when the switch is something you want live. */
function switchTone(state: string, realSpend: boolean): "ok" | "warn" | "bad" | "muted" {
  if (state === "live") {
    // A LIVE real-spend switch is not a "healthy" green — it means money or messages are
    // genuinely going out. That is a state to be aware of, not to be reassured by.
    return realSpend ? "warn" : "ok";
  }
  if (state === "paused") return "warn";
  if (state === "disabled") return "muted";
  return "muted"; // blocked — the safe default posture
}

/**
 * System — health checks and the platform's provider switches.
 *
 * ── DISPLAY ONLY, STRUCTURALLY ──────────────────────────────────────────────────────────
 * There is no toggle on this page and there cannot be one: enabling a real provider is an
 * env/deploy action, staging-first and key-required (CLAUDE.md §2 #5), and the API has no
 * enable route by construction. `pause_via` is rendered as DOCUMENTATION — the env lever an
 * operator would actually pull — rather than as a button that would lie about what the
 * portal can do.
 *
 * ── IT DEGRADES BY ROLE RATHER THAN 403-ING ─────────────────────────────────────────────
 * The switch list needs `toggle_kill_switch` (super admin only). Health does not. So a
 * support or analyst admin gets the health half and an honest explanation of the missing
 * half, instead of a page that refuses to load — the health of the platform is not a secret.
 */
export default async function SystemPage() {
  const session = await requireSession();
  if (isAssignedScope(session)) redirect("/companies");
  const maySeeSwitches = can(session.capabilities, "toggle_kill_switch");

  const [healthRes, switchesRes] = await Promise.allSettled([
    getHealth(),
    maySeeSwitches ? getKillSwitchStatus() : Promise.reject(new Error("no capability")),
  ]);
  const probe = healthRes.status === "fulfilled" ? healthRes.value : null;
  const health = probe?.health ?? null;
  const groups = health ? healthGroups(health.checks) : [];
  const switches = switchesRes.status === "fulfilled" ? switchesRes.value : null;

  const mocked: [string, string][] = health
    ? [
        ...(health.checks.ai_posture !== "real"
          ? [["ai posture", health.checks.ai_posture] as [string, string]]
          : []),
        ...health.checks.ai_tasks
          .filter((task) => task.breaching)
          .map((task) => [`${task.task_type} fallback`, "breaching"] as [string, string]),
      ]
    : [];

  return (
    <div className="page">
      <PageHeader
        title="System"
        description="Live dependency health and the platform's provider switches."
      />

      {mocked.length > 0 && (
        <section className="notice notice--warn notice--row" role="status">
          <span>
            <strong>
              {mocked.length} dependenc{mocked.length === 1 ? "y is" : "ies are"} simulated.
            </strong>{" "}
            The platform is up, but {mocked.map(([k]) => k.replace(/_/g, " ")).join(", ")}{" "}
            {mocked.length === 1 ? "is" : "are"} not exercising a real provider.
          </span>
          <InfoPopover label="About simulated dependencies">
            <p>
              A green overall status with a mocked dependency behind it is how a staging environment
              looks healthy for weeks while proving nothing.
            </p>
          </InfoPopover>
        </section>
      )}

      <section className="panel" aria-labelledby="sy-health">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="sy-health">
              System health
            </h2>
            <p className="panel__sub">Live from the API health probe.</p>
          </div>
          {probe ? (
            <span
              className={`pill pill--${probe.state === "ok" ? "ok" : probe.state === "degraded" ? "warn" : "bad"}`}
            >
              {probe.state === "ok"
                ? "Healthy"
                : probe.state === "degraded"
                  ? "Degraded"
                  : "Unreachable"}
            </span>
          ) : null}
        </div>

        {health === null ? (
          <div className="state state--error">
            <h3 className="state__title">The health probe is unreachable</h3>
            <p className="state__body">
              No dependency status could be read at all. The API is down, this portal cannot reach
              it, or its health response did not match the contract — the platform&apos;s real
              health is unknown from here rather than fine.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/system">
                <Icon name={ACTION_ICON.retry} />
                Retry
              </Link>
            </div>
          </div>
        ) : (
          <>
            {probe?.state === "degraded" ? (
              <div className="alert alert--warn" role="status">
                <p className="alert__body">
                  The API answered HTTP {probe.httpStatus}: a hard dependency is down. The checks
                  below come from that same response.
                </p>
              </div>
            ) : null}
            {groups.map((group) => (
              <div className="panel-section" key={group.id}>
                <h3 className="panel__section-title">{group.title}</h3>
                <ul className="health">
                  {group.rows.map((row) => (
                    <li className="health__row health__row--rich" key={row.key}>
                      <span className={`dot dot--${row.tone}`} aria-hidden="true" />
                      <span className="health__name">
                        {row.label}
                        {row.note ? <span className="health__note">{row.note}</span> : null}
                      </span>
                      <span className={`health__value health__value--${row.tone}`}>
                        {row.value}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <p className="field__help">
              Environment <strong>{health.environment}</strong>
              {health.build ? (
                <>
                  {" "}
                  · build <code className="code">{health.build}</code>
                </>
              ) : null}
              . A check reading <code>mock</code> is deliberately amber, never green.
            </p>
          </>
        )}
      </section>

      <section className="panel" aria-labelledby="sy-switches">
        <div className="panel__head">
          <h2 className="panel__title" id="sy-switches">
            Provider switches
          </h2>
          <p className="panel__sub">
            Read-only. Enabling a real provider is an env/deploy action and is never a portal toggle
            — the lever is shown so you know what to pull, not so you can pull it here.
          </p>
        </div>

        {!maySeeSwitches ? (
          // Not an error: this half of the page is withheld by role, and saying so plainly
          // is the difference between a permission boundary and a broken screen.
          <div className="state">
            <h3 className="state__title">Switch state is not available to your role</h3>
            <p className="state__body">
              Reading it requires the <code>toggle_kill_switch</code> capability, which only a super
              admin holds. Nothing failed, and dependency health above is available to every admin.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/roles">
                <Icon name="shield-check" />
                Roles and capabilities
              </Link>
            </div>
          </div>
        ) : switches === null ? (
          <div className="state state--error">
            <h3 className="state__title">Switch state could not be loaded</h3>
            <p className="state__body">
              You hold the capability, but the read failed — so which providers are live is unknown
              here, not off. Never treat a missing switch table as proof that real spend is
              disabled; confirm from the environment before acting on it.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/system">
                <Icon name={ACTION_ICON.retry} />
                Retry
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="tablewrap">
              <table className="table">
                <caption className="sr-only">Provider and operational switches</caption>
                <thead>
                  <tr>
                    <th scope="col">Switch</th>
                    <th scope="col">State</th>
                    <th scope="col">Spends money</th>
                    <th scope="col">Detail</th>
                    <th scope="col">Pause via</th>
                  </tr>
                </thead>
                <tbody>
                  {switches.switches.map((s) => (
                    <tr key={s.key}>
                      <td>
                        {s.label}
                        <span className="table__meta">{s.category.replace(/_/g, " ")}</span>
                      </td>
                      <td>
                        <StatusPill
                          value={s.state}
                          tone={switchTone(s.state, s.real_spend)}
                          title={
                            s.state === "live" && s.real_spend
                              ? "Live AND spends real money — worth knowing, not reassuring"
                              : undefined
                          }
                        />
                      </td>
                      <td className="table__meta">{s.real_spend ? "yes" : "no"}</td>
                      <td className="table__meta">{s.detail ?? "—"}</td>
                      <td>
                        <code className="mono">{s.pause_via}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="field__help">{switches.note}</p>
          </>
        )}
      </section>
    </div>
  );
}
