/**
 * Solid, rounded microphone glyph drawn in code for the product mockups (the
 * shared @badabhai/icons subset has no microphone). Decorative only — the
 * surrounding mockup carries the accessible name. Inherits currentColor.
 */
export function MicGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className ?? "mkt-mic-glyph"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="8" y="2" width="8" height="12" rx="4" fill="currentColor" />
      <path
        d="M4.5 11a1.5 1.5 0 0 1 3 0 4.5 4.5 0 0 0 9 0 1.5 1.5 0 0 1 3 0 7.5 7.5 0 0 1-6 7.3V20h2.5a1.5 1.5 0 0 1 0 3h-8a1.5 1.5 0 0 1 0-3H10.5v-1.7A7.5 7.5 0 0 1 4.5 11Z"
        fill="currentColor"
      />
    </svg>
  );
}
