/**
 * #3178 — the copy of the team-invite landing (/team/accept).
 *
 * Static lines only: nothing here names an organisation, an email address or whether an account
 * exists (ADR-0047, no enumeration). The invitee is told how to reach the EXISTING team — sign in
 * or create an account with the invited email — and that they never register a company of their
 * own to join it.
 */
export const ACCEPT_INVITE_COPY = {
  eyebrow: "Team invite",
  title: "Join your team",
  lead: "You have been invited to join a team's hiring desk on BadaBhai.",

  signedOut: {
    heading: "Sign in to accept",
    steps: [
      "Sign in with the email address this invite was sent to.",
      "New to BadaBhai? Create an account with that same email. Choose the same account type " +
        "as the team that invited you (Company or Agency) and enter their company name.",
      "You join your team's existing company. You do not need to fill in company details of " +
        "your own: if you are asked for them, open the invite link from your email again.",
    ],
    cta: "Sign in to accept",
    ctaPending: "Sign in",
    afterSignIn:
      "After signing in, come back to this page to accept. If you are not brought back, open " +
      "the invite link from your email again.",
  },

  signedIn: {
    /** Followed by the signed-in account's own email, shown back to them only. */
    as: "Signed in as",
    hint:
      "The invite works only for the email address it was sent to. If this is not that account, " +
      "sign out and sign in with the invited email.",
  },
} as const;
