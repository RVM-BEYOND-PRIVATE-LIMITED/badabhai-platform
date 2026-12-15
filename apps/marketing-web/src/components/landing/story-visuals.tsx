import type { CSSProperties } from "react";
import { Icon } from "@badabhai/icons";
import { BadaBhaiLogo } from "../logo";
import { MicGlyph } from "./mic-glyph";
import { VoiceWave } from "./voice-wave";

const FLOW_WAVE = [34, 62, 44, 88, 56, 100, 48, 78, 40, 68, 32, 54, 72, 46];
const FLOW_SKILLS = ["CNC turning", "Fanuc", "Sheet metal"];
const FLOW_FACTS: readonly { label: string; value: string }[] = [
  { label: "Trade", value: "CNC Operator" },
  { label: "Experience", value: "6 years" },
  { label: "Location", value: "Pune" },
];

/**
 * For workers story visual — phone voice conversation → AI-built profile and
 * resume card. Decorative product mockup with one accessible name.
 */
export function WorkerFlowVisual() {
  return (
    <div
      className="mkt-flow mkt-flow--worker"
      role="img"
      aria-label="Product preview: a worker answers three questions by voice in the BadaBhai app, and AI turns the conversation into a ready profile and resume with trade, experience and skills."
    >
      <div className="mkt-flow__phone">
        <div className="mkt-phone__screen">
          <div className="mkt-phone__top">
            <BadaBhaiLogo variant="mark" size={20} />
            <span className="mkt-phone__title">BadaBhai</span>
            <span className="mkt-phone__live">Voice</span>
          </div>
          <div className="mkt-phone__chat mkt-phone__chat--flow">
            <p className="mkt-bubble mkt-bubble--ai">Aap kaun sa kaam karte hain?</p>
            <div className="mkt-bubble mkt-bubble--voice">
              <span className="mkt-mic">
                <MicGlyph />
              </span>
              <VoiceWave levels={FLOW_WAVE} className="mkt-wave--grow" />
              <span className="mkt-bubble__time">0:08</span>
            </div>
            <p className="mkt-bubble mkt-bubble--self">Main CNC operator hoon, 6 saal se.</p>
            <p className="mkt-bubble mkt-bubble--ai">Aur kahan rehte ho?</p>
            <p className="mkt-bubble mkt-bubble--self">Pune.</p>
            <p className="mkt-bubble mkt-bubble--ai">Shukriya — profile taiyaar!</p>
          </div>
          <div className="mkt-phone__input">
            <span className="mkt-phone__mic">
              <MicGlyph />
            </span>
            <span className="mkt-phone__hint">Voice ya chat</span>
          </div>
        </div>
      </div>

      <div className="mkt-flow__side">
        <div className="mkt-resume">
          <div className="mkt-resume__head">
            <span className="mkt-resume__avatar">
              <Icon name="user" size="md" />
            </span>
            <span className="mkt-resume__id">
              <span className="mkt-resume__name">Worker profile</span>
              <span className="mkt-resume__role">CNC Operator · 6 yrs</span>
            </span>
            <span className="mkt-pill mkt-pill--ready">
              <Icon name="check-circle" size="sm" />
              Ready
            </span>
          </div>
          <dl className="mkt-resume__facts">
            {FLOW_FACTS.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <div className="mkt-resume__skills">
            <span className="mkt-resume__label">Skills</span>
            <span className="mkt-resume__chips">
              {FLOW_SKILLS.map((skill) => (
                <span key={skill}>{skill}</span>
              ))}
            </span>
          </div>
          <p className="mkt-resume__foot">
            <Icon name="file-dashed" size="sm" />
            Profile + resume, built from the conversation
          </p>
        </div>
        <div className="mkt-flow__tags">
          <span className="mkt-flow__tag">
            <Icon name="chat-circle-dots" size="sm" />
            Voice ya chat — no typing required
          </span>
          <span className="mkt-flow__tag">
            <Icon name="sparkle" size="sm" />
            AI-built profile
          </span>
        </div>
      </div>
    </div>
  );
}

const CANDIDATES: readonly {
  role: string;
  meta: string;
  skills: readonly string[];
  fill: string;
}[] = [
  { role: "CNC Operator", meta: "6 yrs · Pune", skills: ["CNC turning", "Fanuc"], fill: "92%" },
  { role: "CNC Programmer", meta: "4 yrs · Pune", skills: ["CAM", "G-code"], fill: "80%" },
  { role: "Welder", meta: "5 yrs · Faridabad", skills: ["MIG", "TIG"], fill: "72%" },
];

/**
 * For employers story visual — ranked, faceless candidates with a skill-match
 * bar and an unlock action. Decorative product mockup with one accessible name;
 * the rows are illustrative, not real candidates or platform metrics.
 */
export function EmployerShortlistVisual() {
  return (
    <div
      className="mkt-flow mkt-flow--employer"
      role="img"
      aria-label="Product preview: an employer's shortlist of three faceless candidates ranked by skill and experience match for a CNC Operator role, each with an unlock contact action."
    >
      <div className="mkt-board">
        <div className="mkt-board__head">
          <div>
            <p className="mkt-board__kicker">Shortlist</p>
            <p className="mkt-board__role">CNC Operator · Pune</p>
          </div>
          <span className="mkt-pill mkt-pill--mask">
            <Icon name="mask-happy" size="sm" />
            Faceless review
          </span>
        </div>
        <ol className="mkt-board__rows">
          {CANDIDATES.map((candidate, index) => (
            <li
              key={candidate.role}
              className={
                index === 0 ? "mkt-board__row mkt-board__row--top" : "mkt-board__row"
              }
            >
              <span className="mkt-board__rank">{index + 1}</span>
              <span className="mkt-avatar">
                <Icon name="mask-happy" size="sm" />
              </span>
              <span className="mkt-board__who">
                <span className="mkt-board__title">
                  <strong>{candidate.role}</strong>
                  <small>{candidate.meta}</small>
                </span>
                <span className="mkt-board__chips">
                  {candidate.skills.map((skill) => (
                    <span key={skill}>{skill}</span>
                  ))}
                </span>
              </span>
              <span className="mkt-board__score">
                <span className="mkt-board__bar" aria-hidden="true">
                  <span
                    className="mkt-board__fill"
                    style={{ "--mkt-fill": candidate.fill } as CSSProperties}
                  />
                </span>
                <small>Skill match</small>
              </span>
            </li>
          ))}
        </ol>
        <div className="mkt-board__foot">
          <span className="mkt-board__note">
            <Icon name="lock-key" size="sm" />
            Faceless until you unlock
          </span>
          <span className="mkt-board__unlock">
            <Icon name="lock-key-open" size="sm" />
            Unlock contact
          </span>
        </div>
      </div>
      <div className="mkt-flow__tags">
        <span className="mkt-flow__tag mkt-flow__tag--yellow">
          <Icon name="crosshair" size="sm" />
          Ranked by real skill and experience match
        </span>
        <span className="mkt-flow__tag">
          <Icon name="currency-inr" size="sm" />
          Unlock with credits
        </span>
      </div>
    </div>
  );
}
