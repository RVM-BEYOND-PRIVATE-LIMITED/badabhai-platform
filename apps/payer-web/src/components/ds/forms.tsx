/**
 * BadaBhai Design System — FORM primitives (typed React wrappers).
 *
 * These are SHARED (no "use client"): purely presentational, no state, no effects and no
 * internally-defined handlers — they only forward `onClick`/`onChange` etc. via
 * `...rest`, so a consumer adopts the right runtime (a client screen renders them
 * client-side; a server component renders them server-side). The one hook is `useId`
 * (see {@link useFieldId}), which React also runs in a Server Component. Style comes only from
 * the `.bb-*` design-system classes + tokens (src/styles/ds-components.css). No
 * business logic. Prop contracts mirror docs/design/.../components/forms/*.d.ts.
 *
 * Glyphs come from the shared icon system (`<Icon>` from @badabhai/icons): typed names
 * (`IconName` — a typo fails typecheck), the self-hosted Phosphor FILL font, aria-hidden — text
 * labels always carry the meaning. The icon-only control is `IconButton` in ./icon-button.tsx
 * (a client component: its tooltip dismisses on Escape).
 */
import { useId } from "react";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { Icon, type IconName } from "@badabhai/icons";

/**
 * The id a field's label, control and feedback line share: the caller's `id`, else one from
 * `useId` — the SAME on the server render and on hydration, and unique per field.
 *
 * It used to be a module-level counter. That counter kept counting across requests on the server
 * and restarted in the browser, so the hydrated control's id differed from the server HTML's: the
 * `<label for>` and `aria-describedby` the server sent pointed at an id the browser then replaced
 * (React reports the mismatch and keeps the client value), and two requests could even mint the
 * same id. The hook runs every render — never only when `id` is absent — so the hook order
 * never changes.
 */
function useFieldId(prefix: string, id: string | undefined): string {
  const generated = `${prefix}-${useId()}`;
  return id || generated;
}

/* Shared label + hint/error slots for the Input/Select/Textarea field shell. */
function FieldLabel({ id, label, optional }: { id: string; label?: string; optional?: boolean }) {
  if (!label) return null;
  return (
    <label className="bb-field__label" htmlFor={id}>
      {label}
      {optional && <span className="bb-field__opt"> · optional</span>}
    </label>
  );
}

/*
 * THE FEEDBACK LINE IS THE CONTROL'S DESCRIPTION. It carries `${controlId}-msg` and the control's
 * `aria-describedby` points at it, so a screen reader reads the error (or the hint) with the field
 * — when the payer tabs to it, and when a refused submit moves focus to it. Announced ONCE: the
 * error REPLACES the hint (one message per field, never both), its glyph is decorative
 * (`<Icon>` is aria-hidden), and the line is not a live region — a refusal that moves focus here
 * would otherwise be read twice, once as an alert and again as the focused field's description.
 */
export const fieldFeedbackId = (controlId: string) => `${controlId}-msg`;

/** `aria-describedby`: the caller's own ids first, then the feedback line — each id once. */
export function describedBy(own: string | undefined, feedbackId: string | undefined) {
  const ids = [...(own ?? "").split(/\s+/), feedbackId ?? ""].filter((part) => part !== "");
  return ids.length > 0 ? [...new Set(ids)].join(" ") : undefined;
}

export interface FieldFeedbackProps {
  /** The line's id — normally {@link fieldFeedbackId} of the control it describes. */
  id?: string;
  error?: string;
  hint?: string;
  className?: string;
  /** Set only when the line must announce itself; a field description normally must not. */
  role?: "alert" | "status";
}

/**
 * The ONE field feedback line (error or hint, never both). It is exported so a group control —
 * a chip editor, a custom listbox, a trade picker — describes itself exactly as a DS field does,
 * instead of growing another bespoke error paragraph.
 */
export function FieldFeedback({ id, error, hint, className = "", role }: FieldFeedbackProps) {
  if (error) {
    return (
      <span id={id} role={role} className={["bb-field__error", className].filter(Boolean).join(" ")}>
        <Icon name="warning-circle" />
        {error}
      </span>
    );
  }
  if (hint) {
    return (
      <span id={id} role={role} className={["bb-field__hint", className].filter(Boolean).join(" ")}>
        {hint}
      </span>
    );
  }
  return null;
}

/** The feedback line's id when one renders (an error or a hint), else undefined. */
const feedbackFor = (controlId: string, error?: string, hint?: string) =>
  error || hint ? fieldFeedbackId(controlId) : undefined;

/* ---------- Button ---------- */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * Visual style, one of four kinds (UI revamp P1b): `primary` (brand) is the single CTA per
   * screen; `secondary` outlined; `ghost` nothing until hover; `danger` destructive (muted at
   * rest, solid on hover). `tonal` and `success` are older names kept as aliases: they draw as
   * `secondary` and `primary`. @default 'primary'
   */
  variant?: "primary" | "secondary" | "tonal" | "ghost" | "success" | "danger";
  /** @default 'md' */
  size?: "sm" | "md" | "lg";
  /** Stretch to fill the container width. */
  block?: boolean;
  /** Glyph rendered before the label (sized per control size by `.bb-btn` CSS). */
  iconLeft?: IconName;
  /** Glyph rendered after the label. */
  iconRight?: IconName;
  /**
   * Busy: the label cross-fades to the shared spinner IN PLACE (the label keeps its box, so the
   * button never changes width under the click), `aria-busy` is set, and clicks are blocked
   * (the button is disabled) — but it keeps full opacity: busy is not "unavailable" (#2583).
   */
  loading?: boolean;
}

export function Button({
  variant = "primary",
  size = "md",
  block = false,
  iconLeft,
  iconRight,
  loading = false,
  disabled = false,
  type = "button",
  className = "",
  children,
  ...rest
}: ButtonProps) {
  // Tap-floor guard (#1104): `sm` renders a 36px (--control-sm) control, below the 44px
  // (--control-md) tap floor a REAL action must clear. On phones its HIT AREA is extended to
  // --control-md in CSS (ds-components.css) but its drawn size is not, so it stays available
  // for dense/decorative controls (secondary / ghost / tonal), but a primary / success (CTA) /
  // danger (destructive) action must never ship at `sm` — bump it to `md`. Dev-only, stripped
  // in production.
  if (
    process.env.NODE_ENV !== "production" &&
    size === "sm" &&
    (variant === "primary" || variant === "success" || variant === "danger")
  ) {
    console.error(
      `[bb-ds] Button: size="sm" (--control-sm, below the --tap floor) is not allowed on a ` +
        `"${variant}" action — a real action must clear the tap floor. Use size="md", or a ` +
        `secondary/ghost variant if you genuinely need a dense control.`,
    );
  }

  const cls = [
    "bb-btn",
    `bb-btn--${variant}`,
    size !== "md" ? `bb-btn--${size}` : "",
    block ? "bb-btn--block" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  // The label row is always rendered — while busy it fades out and the spinner overlays it, so
  // the button's width is the label's whether or not it is busy (#2583).
  return (
    <button
      type={type}
      className={cls}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      <span className="bb-btn__label">
        {iconLeft && <Icon name={iconLeft} />}
        {children != null && <span>{children}</span>}
        {iconRight && <Icon name={iconRight} />}
      </span>
      {loading && <span className="bb-btn__spinner bb-spinner" aria-hidden="true" />}
    </button>
  );
}

/* ---------- Input ---------- */
export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  hint?: string;
  error?: string;
  iconLeft?: IconName;
  iconRight?: IconName;
  optional?: boolean;
}

export function Input({
  label,
  hint,
  error,
  iconLeft,
  iconRight,
  optional = false,
  id,
  className = "",
  "aria-describedby": ownDescribedBy,
  ...rest
}: InputProps) {
  const inputId = useFieldId("bb-input", id);
  const feedbackId = feedbackFor(inputId, error, hint);
  const cls = [
    "bb-input",
    iconLeft ? "bb-input--has-left" : "",
    iconRight ? "bb-input--has-right" : "",
    error ? "bb-input--error" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="bb-field">
      <FieldLabel id={inputId} label={label} optional={optional} />
      <div className="bb-input-wrap">
        {iconLeft && (
          <span className="bb-input__icon bb-input__icon--left">
            <Icon name={iconLeft} />
          </span>
        )}
        <input
          id={inputId}
          className={cls}
          aria-describedby={describedBy(ownDescribedBy, feedbackId)}
          {...rest}
        />
        {iconRight && (
          <span className="bb-input__icon bb-input__icon--right">
            <Icon name={iconRight} />
          </span>
        )}
      </div>
      <FieldFeedback id={fieldFeedbackId(inputId)} error={error} hint={hint} />
    </div>
  );
}

/* ---------- Select ---------- */
export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  optional?: boolean;
  children?: ReactNode;
}

export function Select({
  label,
  hint,
  error,
  optional = false,
  id,
  className = "",
  children,
  "aria-describedby": ownDescribedBy,
  ...rest
}: SelectProps) {
  const sid = useFieldId("bb-select", id);
  const feedbackId = feedbackFor(sid, error, hint);
  const cls = ["bb-input", "bb-select", error ? "bb-input--error" : "", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="bb-field">
      <FieldLabel id={sid} label={label} optional={optional} />
      <div className="bb-select-wrap">
        <select
          id={sid}
          className={cls}
          aria-describedby={describedBy(ownDescribedBy, feedbackId)}
          {...rest}
        >
          {children}
        </select>
        <span className="bb-select__chevron">
          <Icon name="caret-down" />
        </span>
      </div>
      <FieldFeedback id={fieldFeedbackId(sid)} error={error} hint={hint} />
    </div>
  );
}

/* ---------- Textarea ---------- */
export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  error?: string;
  optional?: boolean;
  /** @default 4 */
  rows?: number;
}

export function Textarea({
  label,
  hint,
  error,
  optional = false,
  rows = 4,
  id,
  className = "",
  "aria-describedby": ownDescribedBy,
  ...rest
}: TextareaProps) {
  const taId = useFieldId("bb-textarea", id);
  const feedbackId = feedbackFor(taId, error, hint);
  const cls = ["bb-input", "bb-textarea", error ? "bb-input--error" : "", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="bb-field">
      <FieldLabel id={taId} label={label} optional={optional} />
      <textarea
        id={taId}
        className={cls}
        rows={rows}
        aria-describedby={describedBy(ownDescribedBy, feedbackId)}
        {...rest}
      />
      <FieldFeedback id={fieldFeedbackId(taId)} error={error} hint={hint} />
    </div>
  );
}

/* ---------- Checkbox ---------- */
export interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
}

export function Checkbox({ label, className = "", ...rest }: CheckboxProps) {
  return (
    <label className={["bb-choice", "bb-choice--checkbox", className].filter(Boolean).join(" ")}>
      <input type="checkbox" {...rest} />
      <span className="bb-choice__box">
        <Icon name="check" />
      </span>
      {label != null && <span className="bb-choice__label">{label}</span>}
    </label>
  );
}

/* ---------- Radio ---------- */
export interface RadioProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
}

export function Radio({ label, className = "", ...rest }: RadioProps) {
  return (
    <label className={["bb-choice", "bb-choice--radio", className].filter(Boolean).join(" ")}>
      <input type="radio" {...rest} />
      <span className="bb-choice__box">
        <span className="bb-choice__dot" aria-hidden="true" />
      </span>
      {label != null && <span className="bb-choice__label">{label}</span>}
    </label>
  );
}

/* ---------- Switch ---------- */
export interface SwitchProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: ReactNode;
}

export function Switch({ label, className = "", ...rest }: SwitchProps) {
  return (
    <label className={["bb-switch", className].filter(Boolean).join(" ")}>
      <input type="checkbox" role="switch" {...rest} />
      <span className="bb-switch__track">
        <span className="bb-switch__thumb" />
      </span>
      {label != null && <span className="bb-switch__label">{label}</span>}
    </label>
  );
}
