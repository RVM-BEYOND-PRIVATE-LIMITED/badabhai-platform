# @badabhai/design-tokens

The brand token layer for the web portals: one file, `tokens.css`, of CSS custom properties
plus a small base layer, and one breakpoint constant (`breakpoints.js`). No build step, no
runtime.

Consumers: `apps/payer-web` (Company + Agency) and `apps/admin-web`. Each declares
`"@badabhai/design-tokens": "workspace:*"` and imports the file at the top of
`src/app/globals.css`:

```css
@import "@badabhai/design-tokens/tokens.css";
```

Importing it is not side-effect free: besides the variables it sets the reset, `body`,
`h1`–`h5`, `a`, `:focus-visible` and `::selection`, and ships the `.bb-*` / `.ui-*` helper
classes and the `.bb-lockup` logo classes (`package.json` declares `sideEffects: ["*.css"]`).

## Brand source

The Sept 2026 brand kit — `docs/design/BB - Brand Kit/BB - Brand Guidelines.pdf` (colour palette with 80/60/40 tints,
Kilimanjaro Sans headings, Inter body/UI, the two-figure monogram, the BADABHAI logotype) —
restated in the UI/UX block of `CLAUDE.md`. It fixes three colours and two families.
Everything else here (ramps, neutrals, status hues, radii, elevation, motion) is derived from
those values and from the worker app, which already ships the palette in
`apps/worker-app/lib/core/theme/onboarding_theme.dart`. The kit itself (PDF, logo files,
fonts) is in `docs/design/BB - Brand Kit/`.

| CLAUDE.md name          | Value                   | Ramp token        | Role                                         |
| ----------------------- | ----------------------- | ----------------- | -------------------------------------------- |
| `--color-brand-primary` | `#05194C` Shift Blue    | `--navy-900`      | structure: rail, headers, headings, wrappers |
| `--color-brand-accent`  | `#FFB32C` Safety Yellow | `--vermilion-500` | the one action per view, every active state  |
| `--color-brand-surface` | `#F3F5F4` Ivory         | `--paper-2`       | page background                              |

Cards are white (`--surface-card` → `--paper-0`) on the Ivory page. Headings use
`--font-display` (Kilimanjaro Sans), body/UI `--font-sans` (Inter), data/IDs/₹ `--font-mono`
(Roboto Mono). Radii: controls 10 (`--radius-md`), cards 14 (`--radius-lg`), dialogs 16
(`--radius-xl`). Shadows are navy-tinted and quiet; the CTA is flat (`--shadow-brand: none`).

## Naming contract

- The semantic names (`--brand`, `--primary`, `--surface-*`, `--text-*`, `--border-*`,
  `--focus-ring` …) are the names the portals were written against, so their `var(--…)` call
  sites re-skin by value, not by edit. Change values, not names.
- `--brand` / `--primary` = Safety Yellow, the ACTION colour. Text on it is always
  `--text-on-brand` (Shift Blue, 9.39:1).
- `--blue-500` = Shift Blue, the STRUCTURE colour. Razorpay's checkout reads it by name — do
  not rename it.
- `--vermilion-*`, `--saffron-*` and `--marigold-*` are historical names that all resolve to
  the Safety Yellow ramp; `--pink-*` / `--teal-*` fold to navy.
- `--amber-*` (and `--warning`) is caution and deliberately NOT the accent (#1103).
- `--text-heading` is Shift Blue on light surfaces (15.34:1 on Ivory) and white under ink.
- The `CLAUDE.md` names (`--color-brand-primary` / `-accent` / `-surface`) are aliases; new
  components can name the brand role directly.

## Links and focus: navy on light, yellow on navy

The brand block lists yellow for text links, but yellow fails as text on a light surface:

| Pair                                  | Ratio                                |
| ------------------------------------- | ------------------------------------ |
| Safety Yellow on Ivory                | 1.63:1 (under 4.5:1 text and 3:1 UI) |
| Safety Yellow on white                | 1.79:1                               |
| `--text-link` (`--navy-700`) on Ivory | 11.65:1                              |
| Safety Yellow on Shift Blue           | 9.39:1                               |
| Safety Yellow on the ink-theme card   | 9.77:1                               |

So on light surfaces the link is navy text and yellow is the accent (hover underline via
`--border-accent`, the active spine). `--focus-ring` is Shift Blue (16.8:1 on white) and moves
to Safety Yellow under `[data-theme="ink"]`, as does `--text-link`. `--ring-focus` is two-tone
(a 2px `--surface-card` band, then 2px of `--focus-ring`) so it reads on a yellow button too.

The base `:focus-visible` draws that shadow over a transparent `--border-bold` outline. Windows
forced-colors mode drops box-shadows; the transparent outline is invisible in normal mode and is
repainted in the system colour there, so an element that matches only the base rule still shows
focus (#1856). payer-web overrides the outline with its `--focus-outline` pair (system
`Highlight` under forced colours).

## Alpha ladder

`CLAUDE.md` asks for 80 / 60 / 40 % step-downs of the primary tokens. They are declared once,
from channel tokens, so no component writes an `rgb()`/`rgba()` literal (the TSX adherence
fence bans them in screen sources):

- `--brand-primary-rgb` (`5 25 76`), `--brand-accent-rgb` (`255 179 44`)
- `--color-brand-primary-80` (8.61:1 on Ivory), `--color-brand-primary-60`,
  `--color-brand-primary-40`
- `--color-brand-accent-80`, `--color-brand-accent-60`, `--color-brand-accent-40`

Semantic users: `--text-disabled` = primary-40 (disabled, exempt from AA), `--icon-secondary`
= primary-60. If a component needs another alpha, add a named token here.

## On-navy chrome

The rail, sidebar and hero bands are always Shift Blue, so these are the same in both themes:

| Token                    | Value                | Use                             |
| ------------------------ | -------------------- | ------------------------------- |
| `--surface-ink`          | `--navy-900`         | the band itself                 |
| `--surface-ink-2`        | `--navy-950`         | pressed / deepest wrapper       |
| `--surface-ink-hover`    | `--navy-800`         | hover on navy                   |
| `--surface-ink-raised`   | `--navy-700`         | pill / raised on navy           |
| `--surface-ink-active`   | Safety Yellow at 14% | active nav item wash            |
| `--text-on-ink`          | white                | text on navy (16.8:1)           |
| `--text-on-ink-muted`    | `--navy-200`         | secondary text on navy (9.97:1) |
| `--text-on-ink-active`   | Safety Yellow        | active item text (9.39:1)       |
| `--text-on-ink-disabled` | white at 40%         | disabled on navy                |
| `--border-on-ink`        | white at 10%         | dividers on navy                |
| `--border-spine`         | `3px`                | active-nav spine width          |

Logo: `.bb-lockup` (`__tile`, `__mark`, `__word`, `__sub`) puts the mark on a Shift Blue tile;
`.bb-lockup--on-ink` drops the tile on a navy band. Size with `--bb-lockup-size` (defaults to
`--logo-mark-md`; `--logo-mark-sm` / `-lg` also exist).

## Fonts

- `--font-display`: `"Kilimanjaro Sans"`, bundled in this package
  (`fonts/KilimanjaroSans-Regular.woff`, converted from the brand kit's OTF) and declared by an
  `@font-face` with a **relative** URL, so each app's bundler emits it under `/_next/static`.
  One face (Regular, already a heavy display cut) is declared across weights 100–900 so a
  bold heading never gets a synthetic bold. It has no ₹ and no Devanagari; Anek (loaded by
  each app) sits behind it and takes those glyphs. Headings use `--tracking-display` (0).
  **Licence:** the font is commercial ("Nicky Laatz 2022 – All rights reserved"). The owner
  ruled on 2026-09-29 to ship it in this public repo, accepting that.
- `--font-sans`: Inter, then Roboto — buttons, labels, body. Inter ships no Devanagari and
  fallback resolves per glyph, so Hindi/Hinglish runs render in Roboto; Roboto must stay in
  each app's font URL.
- `--font-mono`: Roboto Mono, self-hosted. These `@font-face` URLs are root-relative
  (`/fonts/…`), so they resolve against the importing app: the files live in
  `apps/payer-web/public/fonts` and `apps/admin-web/public/fonts` as byte-identical copies.

## Logo

`.bb-lockup*` draws the brand kit's lockup: the monogram (`/brand/badabhai-mark.png`) on a
Shift Blue tile on light surfaces, straight on the band on navy (`.bb-lockup--on-ink`), and the
official logotype image (`/brand/badabhai-wordmark.png` white, `…-wordmark-navy.png` Shift
Blue) cropped from the kit's `Logotype.png`. The files live in each app's `public/brand/`.

## Motion, press and skeleton (#2570)

The single source for every animation and transition in payer-web and admin-web. Each app's
duration-token fence (`src/app/motion-duration-tokens.css.test.ts`) fails on a hard-coded
duration in any of its stylesheets: name a `--duration-*` token (or a `calc()` of one). A literal
`0s` (an instant visibility flip) is not motion and is allowed.

| Token                  | Value  | Use                                                    |
| ---------------------- | ------ | ------------------------------------------------------ |
| `--duration-press`     | 90ms   | press down                                             |
| `--duration-instant`   | 80ms   | (existing)                                             |
| `--duration-fast`      | 150ms  | hover, popover, press release                          |
| `--duration-page`      | 200ms  | route / page enter                                     |
| `--duration-base`      | 200ms  | panel, drawer, dialog                                  |
| `--duration-sheet`     | 300ms  | bottom sheet                                           |
| `--duration-slow`      | 320ms  | (existing)                                             |
| `--duration-slower`    | 480ms  | (existing)                                             |
| `--duration-celebrate` | 520ms  | success stamp, with `--ease-stamp`                     |
| `--duration-count`     | 600ms  | number count-up                                        |
| `--duration-shimmer`   | 1400ms | one skeleton sheen sweep                               |
| `--duration-fade`      | 150ms  | opacity-only fade; the one motion reduced motion keeps |

Easings: `--ease-enter` (= `--ease-out`) for arrivals, `--ease-exit` (= `--ease-in`) for exits,
which run ~30% shorter than their enter; `--ease-glide` for an indicator sliding between
positions; `--ease-stamp` for success moments only. `--ease-out` / `--ease-in` / `--ease-in-out`
stay. Since the UI revamp's P1, `--ease-out` and `--ease-glide` are one curve,
`cubic-bezier(0.16, 1, 0.3, 1)`; `--ease-in-out` (loops: pulses, shimmer, spinners) and
`--ease-in` (exits) are unchanged.

Distances: `--motion-rise` 6px (max travel for an entering element), `--motion-enter-scale` 0.98
(a dialog enters 0.98 → 1), `--press-depth` 3px, `--press-scale` 0.98, `--stagger-step` 30ms per
item for the first `--stagger-max` (8) items; the rest enter together.

**Reduced motion** (`prefers-reduced-motion: reduce`): every `--duration-*` becomes `0ms`,
`--motion-rise` / `--press-depth` `0px`, `--motion-enter-scale` / `--press-scale` `1`,
`--stagger-step` `0ms`. Only `--duration-fade` survives, at 120ms, for opacity-only fades.

**Press edge** (CRED / NeoPOP): a solid edge under primary and secondary buttons that collapses
on press. Existing brand steps only:

| Token                              | Value                                                  |
| ---------------------------------- | ------------------------------------------------------ |
| `--press-edge-primary`             | `--brand-press` (the darker Safety Yellow step)        |
| `--press-edge-secondary`           | `--navy-900` (Shift Blue)                              |
| `--shadow-press-primary`           | `0 var(--press-depth) 0 0 var(--press-edge-primary)`   |
| `--shadow-press-primary-pressed`   | `0 0 0 0 var(--press-edge-primary)`                    |
| `--shadow-press-secondary`         | `0 var(--press-depth) 0 0 var(--press-edge-secondary)` |
| `--shadow-press-secondary-pressed` | `0 0 0 0 var(--press-edge-secondary)`                  |

At rest `box-shadow: var(--shadow-press-primary)`; on `:active`
`box-shadow: var(--shadow-press-primary-pressed)` and
`transform: translateY(var(--press-depth)) scale(var(--press-scale))` over `--duration-press`,
released over `--duration-fast`.

**Skeleton:** `--skeleton-base` (`--surface-sunken`) is the placeholder fill and
`--skeleton-sheen` (`--surface-card`) the sweep across it, one pass per `--duration-shimmer`.

## Control sizes: touch and mouse

`--control-sm` / `--control-md` / `--control-lg` are **36 / 44 / 52px** in `:root`: the touch
sizes, so a phone, a tablet or any touch screen keeps every target at 44px or more. A mouse —
`@media (hover: hover) and (pointer: fine)`, no width condition — gets the dense desktop sizes
**32 / 36 / 40px** (UI revamp P1, decision D4). Every rule that names a `--control-*` token
follows the pointer; nothing is renamed. A size that must not follow it uses its own token:
`--otp-cell-w` (52px) keeps the OTP cells wide on both. `--tap` (48px, the worker floor) does
not change. `apps/payer-web/src/app/cta-tap-floor.test.ts` pins both sets.

## Radius and breakpoints

`--radius-sm` is 8px (it equalled `--radius-md`, 10px, before #2570).

Four min-width breakpoints, mobile first — phone 375, tablet 600, desktop 1024, wide 1280:

- CSS: `@custom-media --bp-phone`, `--bp-tablet`, `--bp-desktop`, `--bp-wide` in `tokens.css`.
  Custom media needs `postcss-custom-media` to compile; until an app wires it the browser ignores
  the declaration, so use the px value in `@media` and keep it equal to the token.
- TS: `import { BREAKPOINTS } from "@badabhai/design-tokens/breakpoints"` →
  `{ phone: 375, tablet: 600, desktop: 1024, wide: 1280 }` (plain ESM + `.d.ts`, no build).
- `apps/payer-web/src/app/design-tokens-motion.test.ts` keeps the two in step and pins the motion,
  press, skeleton and radius values above.

## Changing a token safely

- One edit re-skins **both** portals (payer-web Company + Agency, and admin-web). Check both.
- Keep `[data-theme="ink"]` in step: a light value that changes meaning needs its ink
  counterpart reviewed.
- Tests that read this file:
  - `apps/payer-web/src/app/ink-parity.test.tsx` — payer-web's `globals.css` must import
    `@badabhai/design-tokens/tokens.css` (not a local copy), and the first
    `[data-theme="ink"]` block here must exist and flip `--surface-page` to `var(--ink-950)`,
    `--text-primary` and `--text-heading` to `var(--paper-1)` and `--text-accent` to
    `var(--vermilion-500)`; the paper lockup's logotype must be knocked out on an ink page.
  - `apps/payer-web/src/app/design-tokens-assets.test.ts` — every `url()` here must resolve to
    a shipped file, and `package.json` `files` must publish its directory.
  - `apps/payer-web/src/app/agency-b5-layout.css.test.ts` — reads `--border-hairline`,
    `--gutter`, `--space-5`, `--space-6` as bare px lengths (their first declaration) and
    requires `--z-sticky` > `--z-raised`.
- Run `npx vitest run` in `apps/payer-web` and `apps/admin-web`.
- A colour change re-measures contrast: update the measured ratio in the comment beside the
  token in `tokens.css`.
- CI: `packages/design-tokens/**` is in both the `payer-web` and `admin-web` path filters of
  `.github/workflows/ci.yml`, so a token edit re-runs both image gates. The `node` job has no
  path filter, and turbo hashes this package's files into both apps' `build`/`test` task
  hashes through the workspace dependency (a `<NONEXISTENT>` `build` task in `--dry=json`), so
  a restored cache entry is not reused after an edit.
