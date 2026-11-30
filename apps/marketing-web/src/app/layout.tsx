import type { Metadata } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import "./globals.css";

/**
 * Brand fonts, SELF-HOSTED from ./fonts (vendored woff2, OFL-licensed
 * Google Fonts static instances) — no build-time network fetch.
 *
 * `next/font/google` was deliberately NOT used: it downloads the CSS from
 * fonts.googleapis.com during `next build`, so any image build without that
 * egress (the CI Docker builder) fails the whole compile with
 * "An error occurred in `next/font`". payer-web/admin-web never had this
 * failure mode — they use zero next/font. Vendored files + next/font/local
 * keep the same CSS-variable API with a fully offline build.
 *
 * Headings render Kilimanjaro Sans via the shared @badabhai/design-tokens
 * @font-face (Sept 2026 brand kit, bundled woff); Anek Latin stays behind it
 * for glyphs the display face lacks (₹, Devanagari). `variable` publishes
 * each family as a CSS custom property on <html>.
 */
const anekLatin = localFont({
  src: [
    { path: "../fonts/anek-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../fonts/anek-latin-700-normal.woff2", weight: "700", style: "normal" },
    { path: "../fonts/anek-latin-800-normal.woff2", weight: "800", style: "normal" },
  ],
  variable: "--font-anek",
  display: "swap",
});
const inter = localFont({
  src: [
    { path: "../fonts/inter-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../fonts/inter-latin-600-normal.woff2", weight: "600", style: "normal" },
    { path: "../fonts/inter-latin-700-normal.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-inter",
  display: "swap",
});

export const metadata: Metadata = {
  title: "BadaBhai — AI-first hiring for India's workforce",
  description:
    "BadaBhai digitizes blue-collar, grey-collar, industrial, construction, and skilled-trade workers through AI-guided profiling and connects them with the employers who need exactly their skills.",
  openGraph: {
    type: "website",
    siteName: "BadaBhai",
    title: "BadaBhai — AI-first hiring for India's workforce",
    description:
      "Skilled workers, verified employers, matched by AI. No resume required to get found; no keyword guesswork to hire.",
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${anekLatin.variable} ${inter.variable}`}>
      <body>{children}</body>
    </html>
  );
}
