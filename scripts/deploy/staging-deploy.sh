#!/usr/bin/env bash
#
# STAGING/PRODUCTION BOX DEPLOY — the body of the `deploy-lightsail` job's ssh step.
#
# WHY THIS IS A FILE AND NOT AN INLINE `script:` BLOCK (#994). GitHub Actions caps a
# single step input at roughly 21 KB. This script had grown to 20,342 characters —
# about 97% of that ceiling — and crossing it does NOT produce a helpful error: the
# WHOLE ci.yml becomes unparseable, GitHub creates no workflow run at all, and because
# `ci-required` therefore never appears, every PR touching this file is BLOCKED
# forever with no explanation. Two PRs (#1001, #1002) hit it on the same day, and the
# failure looked like a mystery in GitHub rather than a size limit.
#
# Measured, not guessed: padding this script to 24,252 chars reproduced it, while the
# identical padding added OUTSIDE the scalar (same file size) did not.
#
# Living here instead means the 21 KB ceiling cannot be reached by editing deploy
# logic, the comments stay next to the code they explain, and the script is diffable
# and lintable with shellcheck. `ci-deploy-script-size.guard.test.ts` keeps the inline
# remainder small so this cannot silently regress.
#
# DO NOT begin any comment line here with the token `# shellcheck` unless it really is
# a directive: shellcheck parses such a line as one, fails on the trailing prose, and
# aborts the WHOLE file with SC1073/SC1072 — analyzing none of it. That is exactly how
# this script, on the production deploy path, sat linted by nothing. A real directive
# also takes no trailing prose: put the reason on the line ABOVE it.
# The "Shellcheck (all tracked shell scripts)" step in the `node` job of
# .github/workflows/ci.yml is what now catches this.
#
# CONTRACT WITH ci.yml:
#   * The box has ALREADY `cd`-ed into the deploy directory and checked out the commit
#     being deployed (GH_SHA, detached; PL-K13), so this file is that commit's version.
#     The script confirms it below and never pulls.
#   * Secrets arrive as environment variables via the ssh action's `envs:` list.
#   * The four values that are runner-side GitHub context — and so cannot be read on the
#     box — are bridged as GH_SHA, GH_ACTOR, GH_REPOSITORY and GHCR_TOKEN. They are
#     REQUIRED; the guard below fails loudly rather than deploying a `sha-` tag built
#     from an empty string, which would resolve to a nonexistent image.
set -e

for _required in GH_SHA GH_ACTOR GH_REPOSITORY GHCR_TOKEN; do
  if [ -z "$(eval "echo \"$${_required}\"")" ]; then
    echo "::error::${_required} is empty — ci.yml must bridge it through the ssh action's env:/envs:. Refusing to deploy with an unresolved image tag."
    exit 1
  fi
done

# ADR-0047: AI_RAW_PII_ENABLED IS PARSED BY TWO SERVICES, AND ITS SECRET CANNOT BE READ BACK.
# The api's `booleanFromString` accepts only true/false/1/0/empty and THROWS at boot on anything
# else. The ai-service matches that grammar (a value like "True" or "yes" stops it booting too),
# but it is recreated FIRST below and the api `up` has no automatic rollback — so a value either
# refuses would take down whichever service it reached. Checked here, before any prune, pull or
# recreate: a bad value fails the job with every running container untouched. The value is never
# echoed.
case "${AI_RAW_PII_ENABLED-}" in
  "" | true | false | 1 | 0) ;;
  *)
    echo "::error::AI_RAW_PII_ENABLED must be exactly true, false, 1, 0 or empty (lowercase). Set the production variable to a literal (gh variable set AI_RAW_PII_ENABLED --env production --body true) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #1823 / ADR-0049: FEED_POSTINGS_UNION_ENABLED — the same boot-time grammar, the same reason.
# The api's `booleanFromString` throws at boot on anything but true/false/1/0/empty, the api `up`
# has no automatic rollback, and the secret cannot be read back — so a typo would take the api
# down. Checked here, before any prune, pull or recreate. The value is never echoed.
case "${FEED_POSTINGS_UNION_ENABLED-}" in
  "" | true | false | 1 | 0) ;;
  *)
    echo "::error::FEED_POSTINGS_UNION_ENABLED must be exactly true, false, 1, 0 or empty (lowercase). Set the production variable to a literal (gh variable set FEED_POSTINGS_UNION_ENABLED --env production --body true) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# Owner ruling 2026-10-06: ADMIN_ENGINE_VIEW_ALLOW_PHONES — the Engine view's demo-handset
# allow-list. The api's config throws at boot on anything but empty or a comma list of `+91` +
# 10 digits (at most 20), and a crash-looping api has no automatic rollback — so the grammar is
# checked here, before any prune, pull or recreate. The value is never echoed.
if [ -n "${ADMIN_ENGINE_VIEW_ALLOW_PHONES-}" ] &&
  ! printf '%s' "${ADMIN_ENGINE_VIEW_ALLOW_PHONES}" | tr -d ' ' |
  grep -Eq '^(\+91[0-9]{10})(,\+91[0-9]{10}){0,19},?$'; then
  echo "::error::ADMIN_ENGINE_VIEW_ALLOW_PHONES must be empty or a comma-separated list of up to 20 numbers of the form +91XXXXXXXXXX. Fix the production secret and re-run. Nothing was deployed."
  exit 1
fi

# #2753 item 13: CONSENT_NOTICE_URL — the privacy notice link GET /consent/notice serves. The
# api's config throws at boot on anything but empty or an https URL, and a crash-looping api has
# no automatic rollback — so the shape is checked here, before any prune, pull or recreate.
if [ -n "${CONSENT_NOTICE_URL-}" ] &&
  ! printf '%s' "${CONSENT_NOTICE_URL}" | grep -Eq '^https://[^[:space:]]+$'; then
  echo "::error::CONSENT_NOTICE_URL must be empty or one https:// URL with no spaces. Fix the production secret and re-run. Nothing was deployed."
  exit 1
fi

# #1904 / ADR-0036 §8: MATCH_V1_ENABLED — the same boot-time grammar, the same reason.
# The api's `booleanFromString` throws at boot on anything but true/false/1/0/empty, the api `up`
# has no automatic rollback, and the secret cannot be read back — so a typo would take the api
# down. Checked here, before any prune, pull or recreate. The value is never echoed.
case "${MATCH_V1_ENABLED-}" in
  "" | true | false | 1 | 0) ;;
  *)
    echo "::error::MATCH_V1_ENABLED must be exactly true, false, 1, 0 or empty (lowercase). Set the production variable to a literal (gh variable set MATCH_V1_ENABLED --env production --body false) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2122: PAYER_LOGIN_METHOD — the payer/agency login channel. The api's config is
# z.enum(email_otp|whatsapp|supabase) and throws at boot on anything else; empty resolves to
# email_otp through compose's `${PAYER_LOGIN_METHOD:-email_otp}`. For email_otp on ZeptoMail
# (EMAIL_PROVIDER unset counts as zeptomail, the compose default), the api's
# assertPayerAuthConfig fails closed at boot without the ZeptoMail set, and ZEPTOMAIL_API_URL
# is needed for any send to leave the box. The api `up` has no automatic rollback, so both are
# checked here, before any prune, pull or recreate. Values are never echoed — only names.
case "${PAYER_LOGIN_METHOD-}" in
  "" | email_otp | whatsapp | supabase) ;;
  *)
    echo "::error::PAYER_LOGIN_METHOD must be exactly email_otp, whatsapp, supabase or empty (empty means email_otp). Fix the production secret and re-run. Nothing was deployed."
    exit 1
    ;;
esac
if [ "${PAYER_LOGIN_METHOD:-email_otp}" = "email_otp" ] &&
  { [ -z "${EMAIL_PROVIDER-}" ] || [ "${EMAIL_PROVIDER}" = "zeptomail" ]; }; then
  _missing_list=""
  for _name in ZEPTOMAIL_API_URL ZEPTOMAIL_API_TOKEN ZEPTOMAIL_MAIL_AGENT EMAIL_FROM_ADDRESS; do
    if [ -z "${!_name-}" ]; then
      _missing_list="${_missing_list:+${_missing_list},}${_name}"
    fi
  done
  if [ -n "${_missing_list}" ]; then
    echo "::error::PAYER_LOGIN_METHOD=email_otp (ZeptoMail) needs these production secrets, which are empty: ${_missing_list}. The api would fail closed at boot. Set them (or set PAYER_LOGIN_METHOD deliberately) and re-run. Nothing was deployed."
    exit 1
  fi
fi

# ADR-0053: PAYER_ORG_TENANCY_MODE — payer org tenancy (off | shadow | on). The api's config is a
# z.enum that throws at boot on anything else (empty reads as unset, and compose's
# `${PAYER_ORG_TENANCY_MODE:-off}` resolves it to off). The api `up` has no automatic rollback
# and the secret cannot be read back, so a typo ("ON", "true") would take the api down. Checked
# here, before any prune, pull or recreate. The value is never echoed.
#
# `on` is accepted since PAY-DB-01 Phase 3 (risk R66, closed): every tenant predicate is converted
# (the T5 allowlist in apps/api/src/payers/payer-tenancy.static.test.ts is down to the plan's §4
# exceptions), so `on` switches the whole payer surface at once. Arming shadow and then on is the
# owner's call (O-8, ORG_TENANCY_PLAN.md §5), never this script's.
case "${PAYER_ORG_TENANCY_MODE-}" in
  "" | off | shadow | on) ;;
  *)
    echo "::error::PAYER_ORG_TENANCY_MODE must be exactly off, shadow, on or empty (lowercase; empty means off). Fix the production secret (gh secret set PAYER_ORG_TENANCY_MODE --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2746: the rollout switches (off | pilot | on). The api's config is a z.enum that throws at boot
# on anything else (empty reads as unset, and compose's `${VAR:-off}` resolves it to off). The api
# `up` has no automatic rollback and a secret cannot be read back, so a typo ("ON", "true") would
# take the api down. Checked here, before any prune, pull or recreate. The value is never echoed.
case "${JOB_AUDIENCE_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::JOB_AUDIENCE_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set JOB_AUDIENCE_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${CAMPUS_DRIVE_REQUESTS_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::CAMPUS_DRIVE_REQUESTS_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set CAMPUS_DRIVE_REQUESTS_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${APPLICANT_FACTS_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::APPLICANT_FACTS_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set APPLICANT_FACTS_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${CONTACT_RULES_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::CONTACT_RULES_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set CONTACT_RULES_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${THEME_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::THEME_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set THEME_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${OUTCOME_STAGES_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::OUTCOME_STAGES_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set OUTCOME_STAGES_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${CREDIT_RULES_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::CREDIT_RULES_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set CREDIT_RULES_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${POSTING_CHOICE_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::POSTING_CHOICE_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set POSTING_CHOICE_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${SELLER_GST_MODE-}" in
  "" | registered | unregistered) ;;
  *)
    echo "::error::SELLER_GST_MODE must be exactly registered, unregistered or empty (lowercase; empty means registered). Fix the production variable (gh variable set SELLER_GST_MODE --env production --body registered) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${ONLINE_INTERVIEWS_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::ONLINE_INTERVIEWS_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set ONLINE_INTERVIEWS_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${GOOGLE_MEET_ACCESS_TYPE-}" in
  "" | TRUSTED | OPEN | RESTRICTED) ;;
  *)
    echo "::error::GOOGLE_MEET_ACCESS_TYPE must be exactly TRUSTED, OPEN, RESTRICTED or empty (uppercase; empty means TRUSTED). Fix the production variable and re-run. Nothing was deployed."
    exit 1
    ;;
esac
if [ "${ONLINE_INTERVIEWS_ROLLOUT-}" = "pilot" ] || [ "${ONLINE_INTERVIEWS_ROLLOUT-}" = "on" ]; then
  for name in GOOGLE_CLIENT_EMAIL GOOGLE_PRIVATE_KEY GOOGLE_WORKSPACE_ORGANIZER_EMAIL; do
    if [ -z "$(printenv "$name" | tr -d '[:space:]')" ]; then
      echo "::error::ONLINE_INTERVIEWS_ROLLOUT is ${ONLINE_INTERVIEWS_ROLLOUT} but $name is empty: no Meet link could be made. Set the production secret (gh secret set $name --env production) or turn the switch off, and re-run. Nothing was deployed."
      exit 1
    fi
  done
fi
case "${MANAGED_HIRING_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::MANAGED_HIRING_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set MANAGED_HIRING_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${OUTBOUND_SIGNALS_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::OUTBOUND_SIGNALS_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set OUTBOUND_SIGNALS_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${CREDIT_CHECKOUT_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::CREDIT_CHECKOUT_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set CREDIT_CHECKOUT_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac
case "${COMPANY_PROFILE_GATE_ROLLOUT-}" in
  "" | off | pilot | on) ;;
  *)
    echo "::error::COMPANY_PROFILE_GATE_ROLLOUT must be exactly off, pilot, on or empty (lowercase; empty means off). Fix the production variable (gh variable set COMPANY_PROFILE_GATE_ROLLOUT --env production --body off) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2542 / TD25: TRUST_PROXY_HOP_COUNT — how many X-Forwarded-For hops the api trusts for `req.ip`.
# The box has exactly ONE appending nginx in front of the api, so the only correct values are 0
# (dormant: socket peer) and 1 (armed). 2 or more is not "more permissive", it is a spoof: Express
# would then trust an entry the CLIENT wrote, and anyone could rotate their rate-limit identity.
# Non-numeric text stops the api booting (z.coerce.number), and the api `up` has no automatic
# rollback. So only empty/0/1 pass, checked here before any prune, pull or recreate. Empty means 0
# through compose's `${TRUST_PROXY_HOP_COUNT:-0}`. The value is never echoed.
case "${TRUST_PROXY_HOP_COUNT-}" in
  "" | 0 | 1) ;;
  *)
    echo "::error::TRUST_PROXY_HOP_COUNT must be exactly 0, 1 or empty (empty means 0). This box has one nginx hop; any other value lets a client choose its rate-limit identity. Fix the production secret (gh secret set TRUST_PROXY_HOP_COUNT --env production --body 0) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2753 item 11: POJ_PARTNER_SHARE_PERCENT — the partner's share of a pay-on-joining fee, a whole
# percent. The api parses it as an integer 0..100 at boot (z.coerce.number), so "70%" or "seventy"
# would crash-loop it with no automatic rollback. Only empty or 0..100 pass, checked here before any
# prune, pull or recreate. Empty means 70 through compose's `${POJ_PARTNER_SHARE_PERCENT:-70}`.
case "${POJ_PARTNER_SHARE_PERCENT-}" in
  "" | [0-9] | [1-9][0-9] | 100) ;;
  *)
    echo "::error::POJ_PARTNER_SHARE_PERCENT must be a whole number from 0 to 100, or empty (empty means 70). Fix the production secret (gh secret set POJ_PARTNER_SHARE_PERCENT --env production --body 70) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2753 item 10: UNLOCK_FOLLOWUP_AFTER_DAYS — the company follow-up's wait, whole days. The api parses
# it as a positive integer at boot (positiveIntFromString), so "0", "7d" or "seven" would crash-loop
# it with no automatic rollback. Only empty or 1..999 pass, checked here before any prune, pull or
# recreate. Empty means 7 through compose's `${UNLOCK_FOLLOWUP_AFTER_DAYS:-7}`.
case "${UNLOCK_FOLLOWUP_AFTER_DAYS-}" in
  "" | [1-9] | [1-9][0-9] | [1-9][0-9][0-9]) ;;
  *)
    echo "::error::UNLOCK_FOLLOWUP_AFTER_DAYS must be a whole number from 1 to 999, or empty (empty means 7). Fix the production secret (gh secret set UNLOCK_FOLLOWUP_AFTER_DAYS --env production --body 7) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2753 item 5: STILL_LOOKING_EVERY_DAYS — how often the monthly check asks, whole days. The api
# parses it as an integer of at least 7 at boot, so "5", "30d" or "thirty" would crash-loop it
# with no automatic rollback. Only empty or 7..999 pass, checked here before any prune, pull or
# recreate. Empty means 30 through compose's `${STILL_LOOKING_EVERY_DAYS:-30}`.
case "${STILL_LOOKING_EVERY_DAYS-}" in
  "" | [7-9] | [1-9][0-9] | [1-9][0-9][0-9]) ;;
  *)
    echo "::error::STILL_LOOKING_EVERY_DAYS must be a whole number from 7 to 999, or empty (empty means 30). Fix the production secret (gh secret set STILL_LOOKING_EVERY_DAYS --env production --body 30) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# #2755 part B: NUMBERS_FREEZE_AFTER_DAYS — how many days after a week ends the numbers sweep freezes
# it, whole days. The api parses it as a positive integer at boot (positiveIntFromString), so "0",
# "3d" or "three" would crash-loop it with no automatic rollback. Only empty or 1..999 pass,
# checked here before any prune, pull or recreate. Empty means 3 through compose's
# `${NUMBERS_FREEZE_AFTER_DAYS:-3}`.
case "${NUMBERS_FREEZE_AFTER_DAYS-}" in
  "" | [1-9] | [1-9][0-9] | [1-9][0-9][0-9]) ;;
  *)
    echo "::error::NUMBERS_FREEZE_AFTER_DAYS must be a whole number from 1 to 999, or empty (empty means 3). Fix the production secret (gh secret set NUMBERS_FREEZE_AFTER_DAYS --env production --body 3) and re-run. Nothing was deployed."
    exit 1
    ;;
esac

# EVERY OTHER BRIDGED BOOLEAN — the same boot-time grammar, the same reason. Each name below is
# in the deploy job's `envs:` list in ci.yml AND parsed by the api's `booleanFromString`
# (packages/config/src/server.ts), which throws at boot on anything but true/false/1/0/empty.
# The three flags above keep their own checks and messages. AI_ENABLE_REAL_CALLS also reaches
# the ai-service, whose pydantic `bool` accepts a superset of this grammar, so refusing here
# blocks nothing that service would boot on. The value is never echoed — only the name.
# bridged-boolean-flags-preflight.guard.test.ts fails if a bridged booleanFromString flag is
# missing from this list, so adding one to `envs:` without adding it here turns CI red.
BRIDGED_BOOLEAN_FLAGS=(
  ADMIN_AI_TRACE_READ_ENABLED
  ADMIN_JOB_AUDIENCE_ENABLED
  ADMIN_NUMBERS_ENABLED
  ADMIN_OUTBOUND_SIGNALS_ENABLED
  AGENCY_PAYOUTS_ENABLED
  AGENCY_TWIN_SYNC_ENABLED
  AI_ALERT_EMAIL_ENABLED
  AI_ENABLE_REAL_CALLS
  AVAILABILITY_ANSWERS_V2_ENABLED
  CAMPUS_CANDIDATE_MOVE_ENABLED
  CAMPUS_LINK_ENABLED
  CAMPUS_RESUME_LINK_ENABLED
  CAMPUS_ADMIN_SSO_ENABLED
  COMPANY_APPROVAL_GATE_ENABLED
  CHAT_COMPANION_ENABLED
  CHAT_COMPANION_V2_CAREER_ENABLED
  CHAT_COMPANION_V2_EDIT_ENABLED
  CHAT_COMPANION_V2_ENABLED
  CHAT_COMPANION_V2_FALTU_ENABLED
  CHAT_COMPANION_V2_NEW_RESUME_ENABLED
  CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED
  CHAT_FREE_CHAT_DISABLED
  CHAT_GENERAL_ROAD_ENABLED
  CHAT_IDENTITY_INTAKE_ENABLED
  CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED
  CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED
  CHAT_TURN_UNDERSTANDING_ENABLED
  CREDIT_BALANCE_AUDIT_ENABLED
  FLOW_CHECK_ENABLED
  FLOW_SYNTHETIC_RUN_ENABLED
  FORM_TENURE_MONTHS_ENABLED
  FORM_TYPED_TENURE_DERIVE_ENABLED
  FREE_CREDIT_PACKS_OFF
  HIRE_RECORDS_ENABLED
  LEVEL_NEEDED_SORT_ENABLED
  MEMBER_INVITES_ENABLE_REAL
  ONLINE_INTERVIEW_CALENDAR_SYNC
  PAYER_APPLICANT_STAGES_ENABLED
  PAYER_SMS_OTP_ENABLED
  PAYMENTS_ENABLE_REAL
  PAY_ON_JOINING_RECORDS_ENABLED
  PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED
  PROFILING_TIERS_ENABLED
  RAZORPAY_RECONCILE_ENABLED
  REFERRAL_HELPER_NAME_ENABLED
  RESUME_AUTOFILL_ENABLED
  RESUME_CHAT_UPDATE_OFFER_ENABLED
  RESUME_OPTION_MAP_REQUIRES_AUTOFILL
  RESUME_QR_SCAN_ENABLED
  RESUME_SKINS_ENABLED
  RETIRED_PRODUCTS_OFF_SALE
  RVM_WAIVER_END_DATES_ENABLED
  SEARCH_EXIT_ENABLED
  SIGNUP_AGE_GATE_ENABLED
  SIGNUP_FREE_CREDITS_OFF
  STILL_LOOKING_CHECK_ENABLED
  STILL_LOOKING_PUSH_ENABLED
  STUDENT_MOVE_CONSENT_ENABLED
  STUDENT_MOVE_ENABLED
  STUDENT_RESUME_IMPORT_ENABLED
  TEST_IMMEDIATE_DELETE_ENABLED
  UNLOCK_FOLLOWUP_ENABLED
  WORK_HISTORY_POLISH_ENABLED
  WORKER_ACTIVITY_ENABLED
)
_bad_flags=0
for _flag in "${BRIDGED_BOOLEAN_FLAGS[@]}"; do
  case "${!_flag-}" in
    "" | true | false | 1 | 0) ;;
    *)
      echo "::error::${_flag} must be exactly true, false, 1, 0 or empty (lowercase). Set the production secret to the lowercase literal you meant (gh secret set ${_flag} --env production, the value entered at the prompt) and re-run. Nothing was deployed."
      _bad_flags=1
      ;;
  esac
done
# #2754 — company sign-in by SMS code, armed: the company's own DLT template id must be set. The
# api refuses to boot armed without FAST2SMS_PAYER_DLT_TEMPLATE_ID (assertPayerAuthConfig), and a
# refused boot is an outage the deploy gate does not roll back, so stop here, before a container
# moves. (#2754 item 3 replaced the blanket refusal that stood here: an SMS code now signs in only
# the one account that PROVED the phone, so arming no longer makes an unproven number a credential.
# Apply the payer_phone_proofs migration before arming; until then every SMS sign-in fails closed.)
# The value is never echoed — only the names.
case "${PAYER_SMS_OTP_ENABLED-}" in
  true | 1)
    _payer_sms_template="${FAST2SMS_PAYER_DLT_TEMPLATE_ID-}"
    if [ -z "${_payer_sms_template//[[:space:]]/}" ]; then
      echo "::error::PAYER_SMS_OTP_ENABLED is armed but FAST2SMS_PAYER_DLT_TEMPLATE_ID is not set (the company sign-in template's DLT id); the api would refuse to boot. Set the production secret (gh secret set FAST2SMS_PAYER_DLT_TEMPLATE_ID --env production) or set PAYER_SMS_OTP_ENABLED to false, and re-run. Nothing was deployed."
      _bad_flags=1
    fi
    ;;
esac
# #2749 part 5b — REAL PAYMENTS (Razorpay). The api refuses to boot with PAYMENTS_ENABLE_REAL on
# and any of the three Razorpay values unset (assertPaymentsConfig), and a refused boot is an
# outage the deploy gate does not roll back, so that combination is refused here, before a
# container moves. Blank or whitespace-only counts as unset, as it does in the api. Only NAMES are
# ever printed, never a value. Three more refusals, also before anything moves:
#   * PAYMENTS_ENABLE_REAL=true while RETIRED_PRODUCTS_OFF_SALE is not on (true or 1, as the api
#     reads it). Hardening 7 (ADR-0065): posting plans, boosts, capacity and top-ups have no
#     real-payments path, so they must be off sale no later than the moment packs cost money.
#   * PAYMENTS_ENABLE_REAL=1. The api reads 1 as on, but payer-web reads only a literal true, so
#     the api would close the free packs and open the real checkout while the portal kept calling
#     the mock top-up. (Any other typo is already refused by the loop above.)
#   * PAYMENTS_ENABLE_REAL=true with a PAYMENTS_PROVIDER_KEY that is not rzp_test_ or rzp_live_
#     followed by the id, with no whitespace: most likely the key SECRET pasted into the key-id
#     slot. With the flag NOT true the same key only WARNS (name only) and the deploy goes on: a
#     bad paste of a secret nothing reads yet must not block every unrelated deploy, but it must
#     block arming. The warning is on the first deploy that carries it, before the flag is flipped.
# Armed with a rzp_test_ key the job prints a warning (no value): expected only for the test-key
# rehearsal in docs/runbooks/2749-switch-on.md. Production takes real money only on rzp_live_.
_payments_key="${PAYMENTS_PROVIDER_KEY-}"
case "${PAYMENTS_ENABLE_REAL-}" in
  true)
    _missing_list=""
    for _name in PAYMENTS_PROVIDER_KEY PAYMENTS_PROVIDER_SECRET RAZORPAY_WEBHOOK_SECRET; do
      _value="${!_name-}"
      if [ -z "${_value//[[:space:]]/}" ]; then
        _missing_list="${_missing_list:+${_missing_list},}${_name}"
      fi
    done
    _value=""
    case "${RETIRED_PRODUCTS_OFF_SALE-}" in
      true | 1) ;;
      *)
        echo "::error::PAYMENTS_ENABLE_REAL is true but RETIRED_PRODUCTS_OFF_SALE is not: the dropped products (plans, boosts, capacity, top-ups) have no real-payments path and must be off sale no later than real money (ADR-0065 hardening 7). Set RETIRED_PRODUCTS_OFF_SALE to true (gh variable set RETIRED_PRODUCTS_OFF_SALE --env production --body true) and re-run. Do not turn PAYMENTS_ENABLE_REAL off to get past this: paid orders would stop settling (docs/runbooks/2749-switch-on.md, Rollback). Nothing was deployed."
        _bad_flags=1
        ;;
    esac
    if [ -n "${_missing_list}" ]; then
      echo "::error::PAYMENTS_ENABLE_REAL is true but these production secrets are empty: ${_missing_list}. The api would refuse to boot. Set them (gh secret set NAME --env production, the value entered at the prompt) and re-run. Do not turn PAYMENTS_ENABLE_REAL off to get past this: paid orders would stop settling (docs/runbooks/2749-switch-on.md, Rollback). Nothing was deployed."
      _bad_flags=1
    else
      case "${_payments_key}" in
        rzp_test_*)
          echo "::warning::Real payments are armed with a Razorpay TEST key (rzp_test_): no real money moves. Expected only during the test-key rehearsal; switch all three secrets to the live set before taking payments."
          ;;
      esac
    fi
    ;;
  1)
    echo "::error::PAYMENTS_ENABLE_REAL must be exactly true, false or empty: the api reads 1 as on but payer-web reads only true, so the two would disagree. The api already reads this 1 as on, so set the literal true (gh variable set PAYMENTS_ENABLE_REAL --env production --body true) and re-run. Nothing was deployed."
    _bad_flags=1
    ;;
esac
if [ -n "${_payments_key//[[:space:]]/}" ]; then
  # The key ID alone: the prefix, then letters and digits only. A `key-id:key-secret` pair (an old
  # example file's shape) or anything else after the id is refused, so the secret never rides here.
  if [[ "${_payments_key}" =~ ^rzp_(test|live)_[A-Za-z0-9]+$ ]]; then
    _payments_key_ok=1
  else
    _payments_key_ok=0
  fi
  if [ "${_payments_key_ok}" -ne 1 ]; then
    if [ "${PAYMENTS_ENABLE_REAL-}" = "true" ]; then
      echo "::error::PAYMENTS_PROVIDER_KEY must be the Razorpay key ID: rzp_test_ or rzp_live_ followed by the id, with no spaces. The key secret belongs in PAYMENTS_PROVIDER_SECRET. Fix the production secret (gh secret set PAYMENTS_PROVIDER_KEY --env production, the value entered at the prompt) and re-run. Nothing was deployed."
      _bad_flags=1
    else
      echo "::warning::PAYMENTS_PROVIDER_KEY is not a Razorpay key ID (rzp_test_ or rzp_live_ followed by the id, with no spaces); the key secret belongs in PAYMENTS_PROVIDER_SECRET. Real payments are off, so this deploy goes on, but arming them will be refused until the production secret is fixed (gh secret set PAYMENTS_PROVIDER_KEY --env production, the value entered at the prompt)."
    fi
  fi
fi
_payments_key=""
# #3178 — REAL TEAM-INVITE EMAIL, armed: the accept page's URL must be set. The api refuses to boot
# with MEMBER_INVITES_ENABLE_REAL on and MEMBER_INVITE_ACCEPT_URL unset (assertMemberInvitesConfig),
# and a refused boot is an outage the deploy gate does not roll back, so stop here, before a
# container moves. It sends through the same email set as the payer sign-in code; on ZeptoMail
# (EMAIL_PROVIDER unset counts as zeptomail) those four values are checked here too, whatever
# PAYER_LOGIN_METHOD says. Blank or whitespace-only counts as unset. Only NAMES are printed.
case "${MEMBER_INVITES_ENABLE_REAL-}" in
  true | 1)
    _missing_list=""
    _invite_url="${MEMBER_INVITE_ACCEPT_URL-}"
    if [ -z "${_invite_url//[[:space:]]/}" ]; then
      _missing_list="MEMBER_INVITE_ACCEPT_URL"
    fi
    _invite_url=""
    if [ -z "${EMAIL_PROVIDER-}" ] || [ "${EMAIL_PROVIDER}" = "zeptomail" ]; then
      for _name in ZEPTOMAIL_API_URL ZEPTOMAIL_API_TOKEN ZEPTOMAIL_MAIL_AGENT EMAIL_FROM_ADDRESS; do
        _value="${!_name-}"
        if [ -z "${_value//[[:space:]]/}" ]; then
          _missing_list="${_missing_list:+${_missing_list},}${_name}"
        fi
      done
      _value=""
    fi
    if [ -n "${_missing_list}" ]; then
      echo "::error::MEMBER_INVITES_ENABLE_REAL is armed but these are empty: ${_missing_list}. The api would refuse to boot. MEMBER_INVITE_ACCEPT_URL is the company website's /team/accept address (gh variable set MEMBER_INVITE_ACCEPT_URL --env production); the email values are the payer sign-in set. Set them, or set MEMBER_INVITES_ENABLE_REAL to false, and re-run. Nothing was deployed."
      _bad_flags=1
    fi
    ;;
esac
# #2890: FLOW_CHECK_THRESHOLDS — the daily flow check's thresholds, comma-separated key=value pairs
# (packages/config/src/flow-check.ts). The api parses it at boot and refuses a malformed pair, an
# unknown key, a key given twice or an out-of-range value, which would crash-loop it with no
# automatic rollback. The same grammar, keys and ranges are checked here, before any prune, pull or
# recreate; the value is never echoed. Empty means every default.
# flow-check-thresholds-preflight.guard.test.ts keeps this key list equal to the api's.
FLOW_CHECK_THRESHOLD_KEYS=" review_wait_hours review_overdue_max zero_reach_grace_hours zero_reach_max untouched_hours untouched_max campus_unlinked_max outbox_undelivered_max campus_missing_max campus_report_max_age_hours "
_ft_value="${FLOW_CHECK_THRESHOLDS-}"
if [[ -n "${_ft_value//[[:space:]]/}" ]]; then
  _ft_ok=1
  _ft_seen=" "
  case "$_ft_value" in ,* | *, | *,,*) _ft_ok=0 ;; esac
  IFS=',' read -r -a _ft_pairs <<< "$_ft_value"
  for _ft_pair in "${_ft_pairs[@]}"; do
    if [[ "$_ft_pair" =~ ^[[:space:]]*([a-z_]+)[[:space:]]*=[[:space:]]*([0-9]{1,6}|off)[[:space:]]*$ ]]; then
      _ft_key="${BASH_REMATCH[1]}"
      _ft_val="${BASH_REMATCH[2]}"
    else
      _ft_ok=0
      continue
    fi
    case "$FLOW_CHECK_THRESHOLD_KEYS" in *" ${_ft_key} "*) ;; *) _ft_ok=0 ;; esac
    case "$_ft_seen" in *" ${_ft_key} "*) _ft_ok=0 ;; esac
    _ft_seen="${_ft_seen}${_ft_key} "
    case "$_ft_key" in
      *_hours)
        if [ "$_ft_val" = off ] || [ $((10#$_ft_val)) -lt 1 ] || [ $((10#$_ft_val)) -gt 720 ]; then
          _ft_ok=0
        fi
        ;;
      *)
        if [ "$_ft_val" != off ] && [ $((10#$_ft_val)) -gt 100000 ]; then
          _ft_ok=0
        fi
        ;;
    esac
  done
  if [ "$_ft_ok" -ne 1 ]; then
    echo "::error::FLOW_CHECK_THRESHOLDS must be comma-separated key=value pairs with known keys, each once: *_hours a whole number 1 to 720, *_max 0 to 100000 or off (for example review_wait_hours=72,zero_reach_max=5), or empty for every default. Fix the production secret (gh secret set FLOW_CHECK_THRESHOLDS --env production, the value entered at the prompt) and re-run. Nothing was deployed."
    _bad_flags=1
  fi
fi
_ft_value=""
# Every bad flag is reported above before this exits, so one run names them all.
if [ "$_bad_flags" -ne 0 ]; then
  exit 1
fi

# CD-1: never leave a registry credential (even an expired job token)
# in the box's ~/.docker/config.json — logout on EVERY exit path.
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
echo "Starting deployment..."
cd ~/deployments/badabhai-platform
# PL-K13: ci.yml has already checked out the commit this run deploys (GH_SHA), detached.
# There is no `git pull` here: on a detached HEAD it would move the box on to main's newest
# commit, and the compose files would no longer match the images pinned below. This only
# confirms the box is where ci.yml put it.
_box_commit="$(git rev-parse HEAD)"
if [ "$_box_commit" != "$GH_SHA" ]; then
  echo "::error::The box is on commit ${_box_commit}, not ${GH_SHA}, the commit this run deploys. Nothing was deployed."
  exit 1
fi
echo "Deploying commit ${GH_SHA}."
echo "Logging into GHCR..."
# CD-1: ephemeral job token (dies with the run) instead of a long-lived
# PAT stored as a repo secret next to a PUBLIC repo. The package is
# PRIVATE (anonymous pull 401-verified), so a login IS required; the
# box only ever pulls during a deploy run, so the ephemeral token
# suffices — and a leaked box can no longer pull outside a run.
echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GH_ACTOR" --password-stdin

# CD-4: pin the IMMUTABLE per-commit tag pushed by build-and-push-image
# (metadata-action type=sha -> prefix "sha-" + short 7-char sha, length
# pinned via DOCKER_METADATA_SHORT_SHA_LENGTH above). Rollback = export
# the previous sha tag and re-run compose up (docs/rollback-guide.md).
#
# ASSIGN THEN EXPORT, ON TWO LINES — for all four image vars below. Do not
# fold them back into `export VAR="$(...)"` (SC2155): in that one-line form
# the exit status is `export`'s, which is ALWAYS 0, so a failed substitution
# is masked and `set -e` sails past it with an EMPTY image ref — a deploy
# that pulls `ghcr.io//badabhai-api:sha-`. Split, the assignment carries the
# substitution's own status and the deploy dies here instead.
API_IMAGE="$(echo "ghcr.io/$GH_REPOSITORY/badabhai-api:sha-$(echo "$GH_SHA" | cut -c1-7)" | tr '[:upper:]' '[:lower:]')"
export API_IMAGE
# TD81(a): the ai-service image, same commit, same immutability rule.
# This export is NOT optional even for an api-only concern: compose
# interpolates the WHOLE overlay before it filters by service or
# profile, so docker-compose.staging.yml's `${AI_SERVICE_IMAGE:?}`
# would fail EVERY command below — including `pull api` — if it were
# missing. Same reason a rollback must export both (docs/rollback-guide.md).
AI_SERVICE_IMAGE="$(echo "ghcr.io/$GH_REPOSITORY/badabhai-ai-service:sha-$(echo "$GH_SHA" | cut -c1-7)" | tr '[:upper:]' '[:lower:]')"
export AI_SERVICE_IMAGE
# GAP-XC-06 (#920): the payer-web image, same commit, same immutability
# rule. Also NOT optional even for an api-only concern, for the identical
# reason AI_SERVICE_IMAGE above is not: compose interpolates the WHOLE
# overlay before filtering by service/profile, so docker-compose.staging.yml's
# `${PAYER_WEB_IMAGE:?}` would fail EVERY command below if it were missing.
PAYER_WEB_IMAGE="$(echo "ghcr.io/$GH_REPOSITORY/badabhai-payer-web:sha-$(echo "$GH_SHA" | cut -c1-7)" | tr '[:upper:]' '[:lower:]')"
export PAYER_WEB_IMAGE
# GAP-XC-06 (#920): apps/admin-web (the INTERNAL admin portal), same commit,
# same immutability rule, and NOT optional either — `${ADMIN_WEB_IMAGE:?}` in
# the overlay would fail every command below, `pull api` included.
ADMIN_WEB_IMAGE="$(echo "ghcr.io/$GH_REPOSITORY/badabhai-admin-web:sha-$(echo "$GH_SHA" | cut -c1-7)" | tr '[:upper:]' '[:lower:]')"
export ADMIN_WEB_IMAGE
# marketing-web (the PUBLIC landing site), same commit, same immutability rule,
# and NOT optional either — `${MARKETING_WEB_IMAGE:?}` in the overlay would fail
# every command below, `pull api` included, for the identical compose
# pre-interpolation reason.
MARKETING_WEB_IMAGE="$(echo "ghcr.io/$GH_REPOSITORY/badabhai-marketing-web:sha-$(echo "$GH_SHA" | cut -c1-7)" | tr '[:upper:]' '[:lower:]')"
export MARKETING_WEB_IMAGE
echo "Deploying image: $API_IMAGE"
echo "Deploying image: $AI_SERVICE_IMAGE"
echo "Deploying image: $PAYER_WEB_IMAGE"
echo "Deploying image: $ADMIN_WEB_IMAGE"
echo "Deploying image: $MARKETING_WEB_IMAGE"

# CD-0: base + staging overlay. The overlay pins NODE_ENV=production and
# makes every production-required secret a fail-loud ${VAR:?} — a box
# without real secrets FAILS HERE at compose interpolation (job goes red)
# instead of booting on the public dev defaults. `--no-deps api` on `up`
# is load-bearing: it is what keeps the compose-internal throwaway
# postgres/adminer from ever starting on this box (see the depends_on
# note in docker-compose.staging.yml) — staging's DATABASE_URL is the
# real (Supabase) Postgres, never the compose-internal one. Passing -f
# explicitly ALSO means the tracked docker-compose.override.yml (a
# local-dev-only postgres remap) is NOT auto-loaded here.
COMPOSE="docker compose -f docker-compose.yml -f docker-compose.staging.yml --profile api"

# CD-6: RECLAIM DISK BEFORE PULLING. Every deploy pulls a NEW immutable
# `sha-<short7>` image and nothing ever removed the old one, so the box's
# disk was monotonically increasing. It hit the wall on 2026-07-22: runs
# for #500, #501 and #503 ALL died with
#   failed to copy: ... no space left on device
# during `pull api` — the FIRST command here, so no container was ever
# recreated and the box kept serving the previous api (the failure mode was
# safe, but the deploy was dead and main stayed red for hours).
#
# SAFETY — why this cannot delete something we still need:
#   * `docker image prune` NEVER removes an image that a container
#     references, so the RUNNING api/redis/proxy images are untouchable
#     here regardless of the filter.
#   * `until=72h` keeps three days of recent `sha-` tags, i.e. the rollback
#     targets docs/rollback-guide.md tells an operator to `up` by tag.
#     Anything older is still in ghcr and re-pullable, so rollback is
#     preserved either way — a cold rollback just re-downloads.
#   * volumes are NEVER pruned (that is badabhai_pgdata / badabhai_redisdata).
#     No `docker system prune`, no `--volumes`, not now, not later.
#   * every step is `|| true`: reclaiming is best-effort and must never turn
#     an otherwise-healthy deploy red.
#
# ESCALATION: if the 72h prune does not get free space over the threshold,
# fall back to pruning ALL unused images. That is still container-safe (see
# above) and is strictly better than a dead deploy.
echo "Disk before reclaim:"; df -h / || true
docker image prune -af --filter "until=72h" || true
docker builder prune -af || true
# $(NF-2) not $4: POSIX `df -P` guarantees the LAST three fields are
# Available / Capacity / Mounted-on, but a device name containing a space
# shifts every positional field (verified: it silently returns USED
# instead of AVAILABLE). Counting from the end cannot be fooled that way.
FREE_MB=$(df -Pm / | awk 'NR==2 {print $(NF-2)}')
echo "Free after conservative prune: ${FREE_MB} MB"
if [ "${FREE_MB:-0}" -lt 4096 ]; then
  echo "::warning::under 4 GB free — pruning ALL unused images (still container-safe)"
  docker image prune -af || true
  # $(NF-2) not $4: POSIX `df -P` guarantees the LAST three fields are
# Available / Capacity / Mounted-on, but a device name containing a space
# shifts every positional field (verified: it silently returns USED
# instead of AVAILABLE). Counting from the end cannot be fooled that way.
FREE_MB=$(df -Pm / | awk 'NR==2 {print $(NF-2)}')
  echo "Free after full prune: ${FREE_MB} MB"
fi
if [ "${FREE_MB:-0}" -lt 2048 ]; then
  echo "::error::only ${FREE_MB} MB free after reclaim — the box needs a bigger disk, not a bigger prune"
  docker system df || true
  exit 1
fi
echo "Disk after reclaim:"; df -h / || true

# ---- #872: FAIL LOUD AS SOON AS A CONTAINER HAS ACTUALLY CRASHED, not only once
# the full poll budget is exhausted. A boot-time fail-closed assert (e.g.
# assertMemberInvitesConfig, assertAuthConfig, ...) exits the process in well under
# a second — every remaining poll attempt after that is dead time, and the eventual
# "never became healthy" message reads identically whether the container is merely
# slow or has been crash-looping the whole wait. `restart: unless-stopped` (base
# compose file) means a crashed container cycles back to `restarting`, which is a
# distinguishable, checkable state — so check it and short-circuit instead of
# waiting out the clock. Two consecutive `restarting`/`exited` reads (not one) avoid
# a false positive on the single instant between `created` and `running` on an
# otherwise-healthy first boot.
container_crashed() {
  # $1: compose service name. Empty/missing output (service not up yet) is NOT a
  # crash signal — only an explicit restarting/exited state is.
  cid="$($COMPOSE ps -q "$1" 2>/dev/null || true)"
  [ -z "$cid" ] && return 1
  status="$(docker inspect -f '{{.State.Status}}' "$cid" 2>/dev/null || true)"
  case "$status" in
    restarting|exited) return 0 ;;
    *) return 1 ;;
  esac
}

# ---- CD-3: THE HEALTH GATE, ONE IMPLEMENTATION FOR EVERY SERVICE ----
#
# This was three near-identical 25-line poll loops differing only in service
# name, URL and budget — the same hand-copying that let the image build steps
# drift, and a fourth app was about to add a fourth copy. Per-service behaviour
# is UNCHANGED: same 2-second interval, same caller-supplied budget, same
# two-consecutive-crash short-circuit (#872), same `logs --tail=100` dump, same
# `::error::` lines.
#
# IT FAILS CLOSED. Every path that is not an observed 2xx from the service's own
# /health returns non-zero — including a caller that forgets an argument — so
# this cannot decay into a health check that is incapable of failing. Each
# caller turns that non-zero into an immediate `exit 1`: an image that EXISTS
# and then will not come up still aborts the deploy on the spot, exactly as
# before. Missing is not the same as unhealthy, and only MISSING is tolerated
# (see the pull helper below).
wait_healthy() {
  # $1 compose service name, $2 health URL, $3 attempt budget (2s apart)
  wh_svc="$1"; wh_url="$2"; wh_attempts="$3"
  if [ -z "$wh_svc" ] || [ -z "$wh_url" ] || [ -z "$wh_attempts" ]; then
    echo "::error::wait_healthy called without a service, url or attempt budget — refusing to report healthy"
    return 1
  fi
  wh_streak=0
  wh_i=1
  while [ "$wh_i" -le "$wh_attempts" ]; do
    if curl -sf "$wh_url" >/dev/null 2>&1; then
      echo "${wh_svc} healthy after attempt ${wh_i}"
      return 0
    fi
    if container_crashed "$wh_svc"; then
      wh_streak=$((wh_streak + 1))
    else
      wh_streak=0
    fi
    if [ "$wh_streak" -ge 2 ]; then
      echo "::error::${wh_svc} container crashed during boot (not just slow) — dumping container logs"
      $COMPOSE logs --tail=100 "$wh_svc"
      return 1
    fi
    sleep 2
    wh_i=$((wh_i + 1))
  done
  echo "::error::${wh_svc} never became healthy — dumping container logs"
  $COMPOSE logs --tail=100 "$wh_svc"
  return 1
}

# ---- DEPLOY WHAT EXISTS, THEN FAIL LOUDLY ----
#
# `build-and-push-image` is a `fail-fast: false` matrix, so this job can now be
# reached with SOME images published for this commit and others not. Two rules,
# and NEITHER of them works without the other:
#
#   1. A MISSING image must not block the services that DO have one. Measured
#      2026-08-18: api and ai-service built AND PUSHED, payer-web's build failed,
#      the whole deploy skipped, and the box received NOTHING — two healthy
#      services held back by one broken one.
#   2. A MISSING image must still FAIL THIS JOB, at the end, after everything
#      that could be deployed has been. Silently skipping it is how payer-web
#      ends up sitting on a weeks-old image while api moves forward and nobody
#      finds out. Availability WITHOUT losing the signal; never one alone.
#
# "EXISTS" IS DECIDED BY ASKING THE REGISTRY, not by trusting the build job's
# status: `$COMPOSE pull <svc>` resolves the immutable `sha-<short7>` tag for
# THIS COMMIT or it does not. That also catches a leg that reported success but
# pushed nothing, and it needs no new state passed between jobs.
#
# Note the exports above are UNCHANGED and still unconditional: compose
# interpolates the WHOLE overlay before filtering by service, so every
# `${..._IMAGE:?}` must resolve for ANY command here — including a pull of an
# unrelated service. A missing image is a REGISTRY fact, never an unset variable.
MISSING_IMAGES=""
DEPLOYED_SERVICES=""

pull_image() {
  # $1 compose service name, $2 the image ref it resolves to (log line only).
  if $COMPOSE pull "$1"; then
    return 0
  fi
  # M3: `$COMPOSE pull` returns non-zero for MORE than "the tag does not
  # exist" — a ghcr outage, a rate limit, an expired token, or a full disk
  # all land here too. Naming only the build legs would send an operator to
  # the wrong place during a registry incident, so the message states what
  # was actually observed (the pull failed) and lists the causes in
  # likelihood order rather than asserting one.
  echo "::warning::could not pull '$1' ($2). Most likely its build leg failed so no image was published for this commit; a ghcr outage, rate limit, expired token or full disk on the box produce the same result. SKIPPING its deploy — it keeps running its previous container. This job will FAIL at the end."
  MISSING_IMAGES="${MISSING_IMAGES}${MISSING_IMAGES:+ }$1"
  return 1
}

image_present() {
  case " ${MISSING_IMAGES} " in
    *" $1 "*) return 1 ;;
    *) return 0 ;;
  esac
}

# PULL PHASE FIRST, EXACTLY AS BEFORE, so the start order below is untouched.
# `|| true` only stops `set -e` from aborting here — pull_image has already
# recorded the failure, and the end-of-script check is what turns it red.
pull_image api "$API_IMAGE" || true
# TD81(a). `--profile api` is what makes this resolve: the ai-service
# declares that profile alongside its own (docker-compose.yml), so it
# is selected here without depending on compose's newer
# "explicitly-named service enables its profile" behaviour — the box's
# compose version is not verified.
pull_image ai-service "$AI_SERVICE_IMAGE" || true
# GAP-XC-06 (#920): same `--profile api` reasoning as ai-service above —
# payer-web declares `profiles: ["api"]` directly on its own service block
# (docker-compose.staging.yml), since it has no base-file counterpart to
# inherit the profile from.
pull_image payer-web "$PAYER_WEB_IMAGE" || true
# admin-web, same `--profile api` reasoning: it declares `profiles: ["api"]`
# on its own service block, having no base-file counterpart to inherit from.
pull_image admin-web "$ADMIN_WEB_IMAGE" || true
# marketing-web, same `--profile api` reasoning: it declares `profiles: ["api"]`
# on its own service block, having no base-file counterpart to inherit from.
pull_image marketing-web "$MARKETING_WEB_IMAGE" || true

# CD-1a: Redis IS box-local (owner decision) — it runs as this compose
# project's `redis` service, so unlike postgres it MUST start here. The
# api reaches it over the compose network at redis:6379, which is what
# the REDIS_URL secret must say (NOT localhost — inside the api container
# localhost is the api itself; and the host port is loopback-bound now).
#
# `--no-deps api` below would never start it (redis is only reachable as
# an api depends_on), so start it EXPLICITLY and FIRST. Naming the service
# starts ONLY it — redis declares no depends_on — so postgres/adminer
# still never start; --no-deps here keeps that true even if redis were
# later given one. Deliberately NOT `--wait`: docker-compose.staging.yml
# records that the box's compose version is unverified, and a flag it
# lacks would fail the deploy outright. Redis serves within ms and the
# api's own boot is far slower, so ordering is safe — and the CD-3 health
# gate below is the real backstop if it is not.
#
# UNCONDITIONAL: redis is a stock upstream image with no per-commit tag, so
# it has no build leg that could be missing.
#
# CD-7 (#994) PRE-FLIGHT: REFUSE TO DEPLOY INTO A DIFFERENT COMPOSE PROJECT.
#
# The project name is what NAMESPACES the volumes, and compose derives it from the
# directory basename. Rename ~/deployments/badabhai-platform, re-clone it elsewhere, or
# deploy from a worktree, and the very next `up` mounts a BRAND-NEW EMPTY volume: every
# worker's session and refresh token gone, deploy green. That is the invisible-wipe vector
# behind #994.
#
# This deliberately does NOT pin the name (no COMPOSE_PROJECT_NAME, no top-level `name:`
# key). Pinning requires KNOWING the live project label, and if the box's real label were
# anything else, the pin would ITSELF perform the wipe on its first run — the cure causing
# the disease. Compose's own resolution stays authoritative; we only assert it still points
# at the container that is actually running.
#
# `container_name: badabhai-redis` is fixed in docker-compose.yml, so `docker ps` finds the
# live one regardless of project, while `$COMPOSE ps -q redis` finds it only if THIS
# invocation resolves the SAME project. The two disagreeing is exactly the drift, caught
# BEFORE `up` can create anything. Both flags predate compose v2, so this adds no version
# risk (the box's version is unverified — see the `--wait` note above).
if [ -n "$(docker ps -q -f name='^badabhai-redis$' || true)" ] \
   && [ -z "$($COMPOSE ps -q redis 2>/dev/null || true)" ]; then
  echo "::error::a badabhai-redis container is running, but this compose invocation cannot see it — the compose project name has DRIFTED (the deploy directory was renamed, re-cloned, or is a worktree). Deploying now would mount a NEW EMPTY session store and force-log-out every worker. Refusing. See docs/ops/staging-session-durability.md."
  exit 1
fi

$COMPOSE up -d --no-deps redis

# CD-7 (#994): PROVE THE SESSION STORE SURVIVED. This redis is not a cache — `session:*`,
# `refresh:*`, `refresh_family:*`, `worker_sessions:*` and `worker_families:*` live ONLY
# here, with no Postgres mirror, so an emptied or re-namespaced keyspace force-logs-out
# every worker on the platform at once and surfaces to them as "PIN sahi nahi" for a PIN
# that is correct.
#
# Nothing detected that before this block. The ONLY redis assertion anywhere — in the
# compose healthcheck and in the api's /health — is PING, and PING PONGs perfectly happily
# at a brand-new empty keyspace. A wipe deployed GREEN.
#
# Redis needs a moment after a recreate (AOF load answers -LOADING to GET/SET), and `up -d`
# above is deliberately not `--wait`. Bounded wait, so a transient not-ready is never
# misreported below as a durability failure.
REDIS_CLI="$COMPOSE exec -T redis redis-cli"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if [ "$($REDIS_CLI PING 2>/dev/null | tr -d '\r')" = "PONG" ]; then break; fi
  sleep 2
done

# Two config assertions HARD-FAIL, deliberately, and deliberately HERE: they run after redis
# is up but BEFORE the api is recreated, so a red job leaves the PREVIOUS api serving (the
# same fail-before-you-touch-containers shape as the CD-6 disk guard above). Never deploy new
# code onto a store that will not keep what it is handed.
#
# UNREADABLE and WRONG are reported differently on purpose. A pipeline's exit status is the
# LAST command's, so a failed `compose exec` would otherwise yield an empty string and be
# announced as "appendonly is ''" — an operator reads that as a broken session store when
# docker merely hiccuped. `exec -T` because the ssh session has no TTY; `tr -d '\r'` because
# redis-cli writes CRLF; CONFIG GET prints the name then the value, hence `tail -n1`.
AOF="$($REDIS_CLI CONFIG GET appendonly 2>/dev/null | tr -d '\r' | tail -n1)"
if [ -z "$AOF" ]; then
  echo "::error::could not read redis config (container not answering after 20s) — this is a DOCKER problem, not necessarily a durability one. Refusing to deploy onto an unverifiable session store."
  exit 1
fi
if [ "$AOF" != "yes" ]; then
  echo "::error::redis appendonly is '$AOF', not 'yes' — worker sessions would not survive a restart. Refusing to deploy onto it."
  exit 1
fi
EVICT="$($REDIS_CLI CONFIG GET maxmemory-policy 2>/dev/null | tr -d '\r' | tail -n1)"
if [ "$EVICT" != "noeviction" ]; then
  echo "::error::redis maxmemory-policy is '$EVICT', not 'noeviction' — live refresh tokens could be evicted under memory pressure, and BullMQ refuses to run against an evicting instance. Refusing to deploy onto it."
  exit 1
fi

# The CANARY is the actual survival test, and it is a WARNING, not a failure: by the time it
# reads empty the sessions are already gone, and failing the job would only add an outage to
# a logout. Written with no TTL (a TTL would expire and manufacture a false wipe alarm),
# under a key in no app namespace. The first deploy after this lands legitimately reports
# MISSING once — that is the baseline being written, not an incident. Every command here is
# `|| true`: under `set -e` a bare redis-cli that exits non-zero (e.g. -LOADING during an AOF
# replay) would kill the deploy, which is precisely what this comment says it must never do.
PREV_CANARY="$($REDIS_CLI GET deploy:canary 2>/dev/null | tr -d '\r' || true)"
if [ -z "$PREV_CANARY" ]; then
  echo "::warning::redis deploy canary MISSING — this keyspace did NOT survive since the last deploy (new/empty volume, a rename of the deploy directory, or a flush). EVERY worker session was destroyed; workers will see 'wrong PIN' until they re-login by OTP. See docs/ops/staging-session-durability.md."
else
  echo "redis keyspace survived; canary from the previous deploy: ${PREV_CANARY}"
fi
$REDIS_CLI SET deploy:canary "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >/dev/null || true
# Observability, not a gate: DBSIZE and the live worker-session lineage count give an
# at-a-glance "did this deploy cost anyone their session" in the job log.
# KEEP THE `| wc -l` — without it this prints every `worker_families:<uuid>` KEY, i.e. a list
# of worker ids, into a CI log. The count is the whole point.
echo "redis DBSIZE: $($REDIS_CLI DBSIZE 2>/dev/null | tr -d '\r' || true)"
echo "worker session lineages: $($REDIS_CLI --scan --pattern 'worker_families:*' 2>/dev/null | wc -l || true)"

# TODO(CD-2, held: 0031 human sign-off + D1): migrations-in-pipeline would
# run HERE — after the image pull, BEFORE the new code boots (CLAUDE.md §2
# ordering: migrations never run after the code that assumes them). Held
# pending owner sign-off on migration 0031 (destructive-adjacent billing-FK
# change, §7 human-gated) + the prod-vs-staging D1 environment answer.
# NOTE (CD-3 scope): the /health gate below checks CONNECTIVITY only
# (SELECT 1 + Redis PING) — a fresh, UNMIGRATED DATABASE_URL still boots
# and 200s while every real endpoint 500s. Until CD-2 lands, applying
# migrations MANUALLY (owner, after 0031 sign-off) is a required pre-step
# to the first real deploy against a fresh DB.

# TD81(a): start the ai-service BEFORE the api, and gate on it.
#
# Ordering: the api tolerates an absent ai-service by design (it
# degrades to its TypeScript mock), so this is not a hard dependency —
# but starting the dependency first means the new api never serves a
# single request into a gap. `--no-deps` keeps the one uniform
# discipline; this service declares no depends_on at all (it is
# DB-free), so nothing else can be dragged up by it.
#
# CD-3 probe: the api's own /health is 200 whether or not the AI service
# exists, so ONLY a direct probe can tell the deploy that the AI path is real
# (TD81's headline complaint: "staging silently runs mocked AI while reporting
# healthy"). localhost works because docker-compose.yml publishes 8000 on
# 127.0.0.1 (loopback-only, CD-1a). /health is the one route exempt from the
# TD67 token middleware, so this probe keeps working after AI_INTERNAL_TOKEN is
# armed. ~30s budget (15 x 2s) — a Python/uvicorn boot is far quicker than the
# Nest api's.
#
# TRADE-OFF, stated deliberately and UNCHANGED: this gate is BEFORE the api
# `up`, so an ai-service image that exists but will not come up still blocks the
# api deploy. That is the intended posture — the box keeps serving the PREVIOUS,
# working api (no partial state) and the job goes RED — and it beats shipping an
# api that silently answers from the mock. What is NEW is only the `if`: an
# ai-service image that was never published for this commit no longer takes the
# api down with it.
if image_present ai-service; then
  $COMPOSE up -d --no-deps ai-service
  echo "Waiting for the AI service to become healthy..."
  wait_healthy ai-service "http://localhost:8000/health" 15 || exit 1
  DEPLOYED_SERVICES="${DEPLOYED_SERVICES}${DEPLOYED_SERVICES:+ }ai-service"
else
  # M1: SKIPPING ai-service MUST NOT ALSO SKIP VERIFYING THE AI PATH.
  # Before this job could deploy a partial set, a failed `pull ai-service`
  # aborted everything under `set -e`, so the api was never deployed without
  # a live ai-service. Now the api CAN proceed — which would silently drop
  # the only check that the AI path is real. TD81(a) is explicit that the
  # api's OWN /health returns 200 whether or not the ai-service exists (it
  # degrades to the TypeScript mock), so a DIRECT probe is the only thing
  # that can tell this deploy the difference. Probe the INCUMBENT container
  # — the one still running from the previous deploy — and hard-stop before
  # the api `up` if it is dead, exactly as the deployed path does. The api
  # keeps serving its previous, working image; nothing is left half-updated.
  echo "ai-service image missing for this commit — verifying the INCUMBENT ai-service is still alive before deploying the api..."
  if ! wait_healthy ai-service "http://localhost:8000/health" 5; then
    echo "::error::ai-service has no image for this commit AND the incumbent container is not healthy. Refusing to deploy the api on top of a dead AI path — it would answer 200 from the mock and look fine. The box keeps its previous api."
    exit 1
  fi
  echo "Incumbent ai-service is healthy; continuing with the api."
fi

# CD-3: health-gate the deploy — the job must go RED when the API does not
# come up (the old unconditional success echo could never fail). Poll on
# the box itself: localhost sidesteps the instance firewall. Same poll
# pattern as the e2e job's /health wait above. ~60s budget (30 x 2s), short-
# circuited early on a confirmed crash (see container_crashed above — #872).
if image_present api; then
  $COMPOSE up -d --no-deps api
  $COMPOSE ps
  echo "Waiting for the API to become healthy..."
  wait_healthy api "http://localhost:3001/health" 30 || exit 1
  DEPLOYED_SERVICES="${DEPLOYED_SERVICES}${DEPLOYED_SERVICES:+ }api"
fi

# ---- GAP-XC-06 (#920): payer-web, started AFTER the api's own health gate
# passes. Not a hard dependency in compose (no depends_on — see the service
# block's own comment for why), but ordering it last here means a broken
# payer-web image never gets a chance to serve a request while the api is
# still coming up, and a payer-web failure below does not block the api
# (already healthy and serving) from having been deployed successfully.
#
# Reached via the box-published (NOT loopback-only — CD-1a does not apply here,
# see the service block's own comment) `PAYER_WEB_PORT`. ~30s budget (15 x 2s) —
# a Next.js standalone server starts about as fast as the ai-service's uvicorn
# boot. `:-3333` must match docker-compose.staging.yml's default EXACTLY: the
# secret is an optional override, so when it is unset this poll has to look at
# the same port compose actually published, not at `http://localhost:/health`.
if image_present payer-web; then
  $COMPOSE up -d --no-deps payer-web
  $COMPOSE ps
  echo "Waiting for payer-web to become healthy..."
  wait_healthy payer-web "http://localhost:${PAYER_WEB_PORT:-3333}/health" 15 || exit 1
  DEPLOYED_SERVICES="${DEPLOYED_SERVICES}${DEPLOYED_SERVICES:+ }payer-web"
fi

# ---- GAP-XC-06 (#920): apps/admin-web, the INTERNAL admin portal, started
# LAST. Same no-depends_on reasoning as payer-web: start order is what keeps a
# broken admin-web from preceding or blocking the two surfaces real users hit,
# both of which are already deployed and health-gated by the time this runs. An
# admin-web failure still turns the job red.
#
# The container publishes on `127.0.0.1:3003` only (R38); since 2026-12-01 the
# host nginx fronts it at `https://admin.52-66-102-53.sslip.io/` with TLS
# (owner decision — no IP allowlist as of that date), so this loopback poll is
# one of the things that can reach the container, not the only thing. Do not
# weaken the portal's own auth here: ADMIN_MFA_REQUIRED and the httpOnly
# `bb_admin_token` cookie are untouched. See the service block in
# docker-compose.staging.yml.
#
# `:-3003` must match that block's default EXACTLY, or an unset override leaves
# this polling a port compose never published. ~30s budget (15 x 2s), same as
# payer-web — an identical Next.js standalone server. /health is unauthenticated
# by design and reads no session, no cookie and no upstream service.
if image_present admin-web; then
  $COMPOSE up -d --no-deps admin-web
  $COMPOSE ps
  echo "Waiting for admin-web to become healthy..."
  wait_healthy admin-web "http://localhost:${ADMIN_WEB_PORT:-3003}/health" 15 || exit 1
  DEPLOYED_SERVICES="${DEPLOYED_SERVICES}${DEPLOYED_SERVICES:+ }admin-web"
fi

# apps/marketing-web, the PUBLIC landing site, started LAST (after admin-web).
# Same no-depends_on reasoning: static content with zero upstream calls, so a
# broken landing image must never precede or block the portals and api. A
# marketing-web failure still turns the job red.
#
# `:-3334` must match the compose default EXACTLY, or an unset override leaves
# this polling a port compose never published. ~30s budget (15 x 2s), same as
# payer-web/admin-web — an identical Next.js standalone server. /health is
# unauthenticated by design and reads no session, no cookie, no upstream.
if image_present marketing-web; then
  $COMPOSE up -d --no-deps marketing-web
  $COMPOSE ps
  echo "Waiting for marketing-web to become healthy..."
  wait_healthy marketing-web "http://localhost:${MARKETING_WEB_PORT:-3334}/health" 15 || exit 1
  DEPLOYED_SERVICES="${DEPLOYED_SERVICES}${DEPLOYED_SERVICES:+ }marketing-web"
fi

# ---- THE LOUD ENDING. This is the half of the design that makes the tolerance
# above safe: everything deployable has now been deployed and health-gated, and
# a service whose image never arrived turns the job RED here rather than
# disappearing into a green tick. Do not "simplify" this into a warning.
echo "Deployed this run: ${DEPLOYED_SERVICES:-(nothing)}"
if [ -n "$MISSING_IMAGES" ]; then
  echo "::error::DEPLOY INCOMPLETE — no image published for this commit (sha-$(echo "$GH_SHA" | cut -c1-7)) for: ${MISSING_IMAGES}. Those services are STILL RUNNING THEIR PREVIOUS IMAGE and are now behind main. Fix the failed build leg and re-run this workflow, or roll the whole box back (docs/rollback-guide.md)."
  exit 1
fi

# PL-K13: one line per finished deploy, newest last. The line before the last names the
# commit to roll back to (docs/rollback-guide.md). A failed write never fails a deploy that
# has already finished.
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) ${GH_SHA}" >> ~/deployments/badabhai-deploys.log || true
echo "Deployment finished successfully!"
