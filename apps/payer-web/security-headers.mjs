/**
 * The company website's security headers (PAY-SEC-08; Play launch PL-K24, P-75 adds the content
 * security policy and HSTS). They live here, not inline in next.config.mjs, so a unit test reads
 * exactly what is sent (src/security-headers.test.ts).
 *
 * THE CONTENT SECURITY POLICY, AND WHY EACH SOURCE IS IN IT:
 *  - script-src 'unsafe-inline': the root layout's two inline head scripts (the no-FOUC theme and
 *    the async font loader) and Next's own inline hydration scripts. A nonce would need a middleware
 *    and a dynamic render of every page. Even so, no script loads from any origin not listed here.
 *  - Razorpay: its checkout script (https://checkout.razorpay.com), and the payment window's frames,
 *    calls and form posts on its own subdomains (https://*.razorpay.com).
 *  - fonts.googleapis.com / fonts.gstatic.com: the web fonts the layout appends (src/lib/theme.ts).
 *  - img-src https: data: blob: — a company logo arrives as a short-lived link to the storage host;
 *    the logo preview and the QR download use blob: URLs.
 *  - frame-ancestors 'none' (with X-Frame-Options DENY): the site is never framed. No plugins
 *    (object-src 'none'); base-uri and form-action stay on this site (and Razorpay's forms).
 *  - Development only: what Next's dev server needs ('unsafe-eval' and the reload websocket).
 *
 * HSTS: production builds only (`next build` runs with NODE_ENV=production). One year, this host
 * only — no includeSubDomains (other names under the domain are not this app's to pin) and no
 * preload. A browser ignores it over plain http, so running the production image locally is
 * unaffected.
 */

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com";
const RAZORPAY_ANY = "https://*.razorpay.com";

/** HSTS max-age: one year, in seconds. */
export const HSTS_MAX_AGE_SECONDS = 31536000;

/**
 * The Content-Security-Policy value.
 * @param {{ production: boolean }} options
 * @returns {string}
 */
export function contentSecurityPolicy({ production }) {
  /** @type {Array<[string, string[]]>} */
  const directives = [
    ["default-src", ["'self'"]],
    [
      "script-src",
      ["'self'", "'unsafe-inline'", RAZORPAY_SCRIPT, ...(production ? [] : ["'unsafe-eval'"])],
    ],
    ["style-src", ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]],
    ["font-src", ["'self'", "data:", "https://fonts.gstatic.com"]],
    ["img-src", ["'self'", "data:", "blob:", "https:"]],
    ["connect-src", ["'self'", RAZORPAY_ANY, ...(production ? [] : ["ws:", "wss:"])]],
    ["frame-src", [RAZORPAY_ANY]],
    ["frame-ancestors", ["'none'"]],
    ["object-src", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'", RAZORPAY_ANY]],
  ];
  return directives.map(([name, sources]) => `${name} ${sources.join(" ")}`).join("; ");
}

/**
 * Every header the site sends on every path.
 * @param {{ production: boolean }} options
 * @returns {Array<{ key: string; value: string }>}
 */
export function securityHeaders({ production }) {
  return [
    // Stop the browser second-guessing a declared Content-Type.
    { key: "X-Content-Type-Options", value: "nosniff" },
    // The portal is never legitimately framed; clickjacking has no use case here.
    { key: "X-Frame-Options", value: "DENY" },
    // Portal URLs carry posting/worker ids in the path — never leak them to a third party.
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Camera and other unneeded features are denied. Voice description needs the microphone on
    // this origin, and Razorpay's checkout iframe needs payment for UPI/cards on Android Chrome.
    {
      key: "Permissions-Policy",
      value:
        'camera=(), microphone=(self), geolocation=(), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com"), usb=(), interest-cohort=()',
    },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ production }) },
    ...(production
      ? [{ key: "Strict-Transport-Security", value: `max-age=${HSTS_MAX_AGE_SECONDS}` }]
      : []),
  ];
}
