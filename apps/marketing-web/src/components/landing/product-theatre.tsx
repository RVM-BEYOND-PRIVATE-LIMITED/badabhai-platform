import type { CSSProperties } from "react";
import { Icon } from "@badabhai/icons";
import { BadaBhaiLogo } from "../logo";
import { MicGlyph } from "./mic-glyph";
import { VoiceWave } from "./voice-wave";

const PHONE_WAVE = [38, 64, 46, 92, 58, 100, 52, 80, 44, 70, 34, 56];
const CHAT_CHIPS = ["CNC Operator", "6 yrs", "Fanuc", "Pune"];

const SHORTLIST: readonly { role: string; fill: string }[] = [
  { role: "CNC Operator", fill: "86%" },
  { role: "CNC Programmer", fill: "74%" },
  { role: "Welder", fill: "66%" },
];

const CANDIDATE_REASONS = [
  "CNC turning — 6 yrs",
  "Fanuc — hands-on",
  "Pune — nearby",
] as const;

/**
 * Code-drawn poster portrait for the worker card. Flat geometric shapes in the
 * brand palette (no stock photography, no fake documentary image, no PII): a
 * CNC operator in a safety helmet and goggles on a hi-vis jacket.
 */
function WorkerPortrait() {
  return (
    <svg
      className="mkt-portrait__art"
      viewBox="0 0 160 200"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <pattern id="mkt-portrait-dots" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="var(--on-ink-overlay-12)" />
        </pattern>
      </defs>
      <rect width="160" height="200" fill="url(#mkt-portrait-dots)" />
      <circle cx="80" cy="88" r="56" fill="none" stroke="var(--on-ink-overlay-14)" strokeWidth="1" strokeDasharray="3 5" />
      <circle cx="80" cy="88" r="46" fill="var(--vermilion-100)" />
      {/* Hi-vis jacket / shoulders */}
      <path d="M10 200 C12 166 34 148 62 140 L98 140 C126 148 148 166 150 200 Z" fill="var(--navy-950)" />
      <rect x="22" y="168" width="34" height="9" rx="4.5" fill="var(--vermilion-500)" />
      <rect x="104" y="168" width="34" height="9" rx="4.5" fill="var(--vermilion-500)" />
      <path d="M62 140 L80 158 L98 140" fill="none" stroke="var(--on-ink-overlay-20)" strokeWidth="3" strokeLinejoin="round" />
      <rect x="78" y="158" width="4" height="42" rx="2" fill="var(--on-ink-overlay-20)" />
      {/* Neck + head */}
      <rect x="68" y="120" width="24" height="28" rx="10" fill="var(--navy-200)" />
      <circle cx="54" cy="101" r="6" fill="var(--navy-300)" />
      <circle cx="106" cy="101" r="6" fill="var(--navy-300)" />
      <ellipse cx="80" cy="99" rx="27" ry="31" fill="var(--navy-200)" />
      {/* Goggles */}
      <rect x="55" y="88" width="50" height="17" rx="8.5" fill="var(--navy-900)" />
      <rect x="60" y="92" width="17" height="9" rx="4.5" fill="var(--navy-300)" />
      <rect x="83" y="92" width="17" height="9" rx="4.5" fill="var(--navy-300)" />
      <rect x="76" y="94" width="8" height="4" rx="2" fill="var(--navy-700)" />
      {/* Smile */}
      <path d="M70 116 Q80 125 90 116" fill="none" stroke="var(--navy-800)" strokeWidth="3" strokeLinecap="round" />
      {/* Safety helmet */}
      <path d="M51 86 C51 52 109 52 109 86 Z" fill="var(--vermilion-500)" />
      <path d="M77 58 h6 v24 h-6 z" fill="var(--vermilion-600)" />
      <rect x="42" y="82" width="76" height="11" rx="5.5" fill="var(--vermilion-600)" />
    </svg>
  );
}

/**
 * Hero "product theatre": layered, code-drawn BadaBhai product mockups on the
 * Shift Blue panel — worker poster card + "Profile ready" sticker, phone voice
 * profile chat, masked candidate card with match reasons, and a shortlist
 * strip. One role="img" so the whole collage is announced as one graphic;
 * the inner mockup text is illustrative, never a claim.
 */
export function ProductTheatre() {
  return (
    <div
      className="mkt-theatre"
      role="img"
      aria-label="BadaBhai product preview: a worker describes his CNC experience by voice in the app, his profile is ready, and an employer sees a faceless candidate card with match reasons and a shortlist."
    >
      <div className="mkt-theatre__float mkt-theatre__portrait">
        <WorkerPortrait />
      </div>

      <div className="mkt-theatre__phone">
        <div className="mkt-phone__screen">
          <div className="mkt-phone__top">
            <BadaBhaiLogo variant="mark" size={20} />
            <span className="mkt-phone__title">BadaBhai</span>
          </div>
          <div className="mkt-phone__chat">
            <p className="mkt-bubble mkt-bubble--ai">
              Namaste! Bol kar batao — kaam kya karte ho?
            </p>
            <div className="mkt-bubble mkt-bubble--voice">
              <VoiceWave levels={PHONE_WAVE} />
              <span className="mkt-bubble__meta">
                <span className="mkt-mic">
                  <MicGlyph />
                </span>
                <span>0:12 · Voice note</span>
              </span>
            </div>
            <p className="mkt-bubble mkt-bubble--ai">Profile taiyaar!</p>
            <div className="mkt-phone__chips">
              {CHAT_CHIPS.map((chip) => (
                <span key={chip} className="mkt-phone__chip">
                  {chip}
                </span>
              ))}
            </div>
          </div>
          <div className="mkt-phone__input">
            <span className="mkt-phone__mic">
              <MicGlyph />
            </span>
            <span className="mkt-phone__hint">Bol kar batao…</span>
          </div>
        </div>
      </div>

      <p className="mkt-theatre__float mkt-theatre__sticker">
        <Icon name="check-circle" size="sm" />
        Profile ready
      </p>

      <div className="mkt-theatre__float mkt-theatre__candidate">
        <div className="mkt-candidate__head">
          <span className="mkt-avatar">
            <Icon name="mask-happy" size="sm" />
          </span>
          <span className="mkt-candidate__id">
            <span className="mkt-candidate__role">CNC Operator</span>
            <span className="mkt-candidate__meta">#A7K · Pune</span>
          </span>
          <span className="mkt-candidate__lock">
            <Icon name="lock-key" size="sm" />
          </span>
        </div>
        <ul className="mkt-candidate__reasons">
          {CANDIDATE_REASONS.map((reason) => (
            <li key={reason}>
              <Icon name="check-circle" size="sm" />
              <span>{reason}</span>
            </li>
          ))}
        </ul>
        <p className="mkt-candidate__note">
          <Icon name="lock-key" size="sm" />
          Faceless until you unlock
        </p>
      </div>

      <div className="mkt-theatre__float mkt-theatre__shortlist">
        <div className="mkt-shortlist__head">
          <span className="mkt-shortlist__title">Shortlist</span>
          <span className="mkt-shortlist__count">3 matched</span>
        </div>
        <ul className="mkt-shortlist__rows">
          {SHORTLIST.map((row, index) => (
            <li key={row.role}>
              <span className="mkt-shortlist__rank">{index + 1}</span>
              <span className="mkt-shortlist__role">{row.role}</span>
              <span className="mkt-shortlist__bar" aria-hidden="true">
                <span
                  className="mkt-shortlist__fill"
                  style={{ "--mkt-fill": row.fill } as CSSProperties}
                />
              </span>
            </li>
          ))}
        </ul>
        <p className="mkt-shortlist__cta">
          <Icon name="lock-key-open" size="sm" />
          Unlock contact
        </p>
      </div>
    </div>
  );
}
