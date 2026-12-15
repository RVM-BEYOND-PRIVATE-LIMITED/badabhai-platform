/**
 * #3241 — what the Campus holding page says. Plain and short. Nothing here tells a visitor WHY a
 * sign-in was refused (the API logs that): "refused" is one sentence whatever the reason, so the
 * page is no oracle for which emails are BadaBhai admins.
 */
export const CAMPUS_FINISH_COPY = {
  working: {
    title: "Signing you in…",
    body: "Finishing your sign-in with Campus.",
  },
  mfa: {
    title: "Authenticator code",
    body: "Enter the 6-digit code from your authenticator app to finish signing in.",
  },
  enrol: {
    title: "Set up your authenticator",
    body: "Your role needs two-step sign-in. Scan the code, then enter the 6 digits it shows.",
  },
  signed_in: { title: "Signed in", body: "Taking you to the portal…" },
  linked: { title: "Campus linked", body: "Taking you back to your account…" },
  awaiting_approval: {
    title: "Waiting for approval",
    body: "A BadaBhai super admin needs to approve your access once. Try again after they do.",
  },
  refused: {
    title: "We couldn't sign you in",
    body: "If you already have a BadaBhai admin account, sign in with it and link Campus from your Account page. Otherwise, ask a BadaBhai super admin.",
  },
  expired: {
    title: "This sign-in has expired",
    body: "Start again from Campus or the sign-in page.",
  },
  unavailable: {
    title: "Campus sign-in is unavailable",
    body: "Campus didn't answer. Try again in a minute, or use your BadaBhai sign-in.",
  },
} as const;
