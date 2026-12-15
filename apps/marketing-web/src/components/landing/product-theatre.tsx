import type { CSSProperties } from "react";
import { Icon } from "@badabhai/icons";
import { BadaBhaiLogo } from "../logo";
import { MicGlyph } from "./mic-glyph";
import { VoiceWave } from "./voice-wave";
import { LandingPhoto } from "./landing-photo";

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
 * Hero "product theatre": layered BadaBhai product mockups and one licensed
 * workshop photograph on the Shift Blue panel — photo card + "Profile ready"
 * sticker, phone voice profile chat, masked candidate card with match reasons,
 * and a shortlist strip. One role="img" so the whole collage is announced as
 * one graphic; the inner mockup text is illustrative, never a claim.
 */
export function ProductTheatre() {
  return (
    <div
      className="mkt-theatre"
      role="img"
      aria-label="BadaBhai product preview: beside a photo of a CNC machine operator's hand setting a digital readout, a worker describes his CNC experience by voice in the app, his profile is ready, and an employer sees a faceless candidate card with match reasons and a shortlist."
    >
      <div className="mkt-theatre__float mkt-theatre__portrait">
        <LandingPhoto
          photo="heroCncOperator"
          sizes="(min-width: 60em) 10rem, 32vw"
          className="mkt-portrait__photo"
          eager
          alt="CNC machine operator's hand setting a digital readout"
        />
        <span className="mkt-portrait__shade" aria-hidden="true" />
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
