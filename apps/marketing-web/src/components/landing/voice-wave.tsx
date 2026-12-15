import type { CSSProperties } from "react";

/**
 * Static voice-message waveform for the product mockups. Each bar height is a
 * percentage passed through the `--mkt-bar` custom property; no animation runs
 * on it (nothing loops or distracts).
 */
export function VoiceWave({
  levels,
  className,
}: {
  levels: readonly number[];
  className?: string;
}) {
  return (
    <span className={className ? `mkt-wave ${className}` : "mkt-wave"} aria-hidden="true">
      {levels.map((level, index) => (
        <span
          key={index}
          className="mkt-wave__bar"
          style={{ "--mkt-bar": `${level}%` } as CSSProperties}
        />
      ))}
    </span>
  );
}
