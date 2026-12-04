# Company-profile gate — switch on

The compulsory registration step: after OTP sign-in, a company with no company record is held
at the registration form and every other portal route refuses it. Shipped in #3101, default
**off**.

| Variable | Absent = `off` | On |
| --- | --- | --- |
| `COMPANY_PROFILE_GATE_ROLLOUT` | Every portal route works as before, with or without a company record. Registration stays optional. | A company whose tenant has no `employer_profiles` / `agency_profiles` row gets `403 { code: "company_profile_incomplete" }` on every payer route **except** the registration path. |

Grammar is the shared rollout one: `off` \| `pilot` \| `on`, lowercase, empty reads as `off`.
The deploy preflight (`scripts/deploy/staging-deploy.sh`) refuses any other value and no
container moves; the api's config enum would throw at boot.

## What is exempt (the payer can still finish registration)

`GET`/`POST /payer/company-profile`, `GET`/`PATCH /payer/me`, `POST /payer/logout`,
`POST /payer/refresh`, `POST /payer/password/set`, the three `phone-proof` routes,
`display-prefs`, `POST /payer/org/invites/accept`, and the QA
`POST /payer/me/delete/immediate`. The list lives in `COMPANY_PROFILE_GATE_EXEMPT` and is
pinned by `payer-company-profile-gate.static.test.ts`; widening it is a reviewed change.

## How completeness is decided

On the **tenant** (`payer_tenant_scope`, i.e. the org anchor under tenancy `on`), never on the
acting login: a team member inherits the company's record, so only a company that has no
record at all is held. A tenancy refusal is a hold (fail closed — no organisation, no standing).

## Order on

1. **Frontend first.** The payer-web onboarding redirect must ship before the gate is armed;
   otherwise a held company sees a 403 on the dashboard with no way forward. Tracked in the
   frontend issue raised alongside #3101.
2. Pilot one company:
   ```
   gh variable set COMPANY_PROFILE_GATE_ROLLOUT --env production --body pilot
   INSERT INTO feature_pilot_payers (feature, payer_id, added_by, reason)
   VALUES ('company_profile_gate', '<payer id>', '<your name>', 'gate pilot');
   ```
   A pilot-list read failure answers `unavailable`, which the gate reads as **not on**
   (open). That is the deliberate direction: a broken pilot list must never lock a company out
   of its own portal.
3. Verify on that company: sign in → redirected to registration → complete → the portal opens.
4. `--body on` for everyone, then redeploy.

## Rollback

```
gh variable set COMPANY_PROFILE_GATE_ROLLOUT --env production --body off
```
and redeploy. The gate reads the switch per request, so nothing is stored and nothing needs
cleaning: every company is immediately reachable again. Records already completed stay.

## Notes

- **No migration.** The gate reads `employer_profiles` / `agency_profiles`, both long applied;
  the rollout key needs no `feature_pilot_payers` schema change.
- **Verification is untouched.** Completing the form leaves `verification_status` at `pending`;
  admin approval (and the GSTIN, for campus drives) is still the separate gate it always was.
- **The 403 is not an enumeration oracle.** It is returned only to the authenticated company
  about itself.
