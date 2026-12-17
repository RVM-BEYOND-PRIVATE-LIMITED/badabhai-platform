# Admin: erase a Campus-created admin's details (`/admin/admins/:id/erase-details`)

Issue #3243 · [ADR-0074 §10](../decisions/0074-campus-admin-sso.md) (owner ruling 15 Dec 2026, security review S10) · code: `eraseAdminDetails` in `apps/api/src/admin/admin-actions.service.ts`, the reason check and tombstone markers in `apps/api/src/admin/admin-details-erasure.ts`, the erase in `AdminRepository.eraseDetails`, the link step in `AdminCampusLinkRepository.endSessionsForErasure` · no migration · no switch

## What it is for

A first Campus sign-in stores that Campus admin's name and email in `admin_users`, encrypted, with the email's keyed hash (ADR-0074 §4). They stay while the person is linked. When the person asks BadaBhai to erase their details (DPDP), a super_admin does it here. Admins are never deleted: the opaque id stays, so every event and audit row that names it still points at "this account".

## Access

`AdminAuthGuard` + `AdminRolesGuard`, capability **`manage_admins`**: `super_admin` only, like every other admin-management route. `ops_admin`, `support` and `analyst` get `403`; no session gets `401`.

## `POST /admin/admins/:id/erase-details`

`:id` is the admin's id (uuid).

```json
{
  "reason_code": "dpdp_erasure_request",
  "reason_text": "The person asked us by letter to erase their details under DPDP"
}
```

- `reason_code` (required): exactly `dpdp_erasure_request`.
- `reason_text` (required): 15–500 characters, no email, phone or other hard identifier (the shared admin reason rule). It must not contain the admin's name or the local part of their email either: any part of either of 3 or more characters, as a whole word, in any case (the #2991 rule). The reason is stored on `audit_logs`, which outlives the erasure.
- The body is strict: any other field is a `400`. The acting admin is the session's.

`200`:

```json
{ "target_id": "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", "changed": true }
```

| Status               | When                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200 changed: true`  | The details were erased and the admin suspended.                                                                                                                        |
| `200 changed: false` | The details were already erased. Nothing is written: no second tombstone, no audit row, no event. Safe to repeat.                                                       |
| `400`                | Bad id, bad or missing reason, a reason with a hard identifier, or a reason that names the admin or repeats their email's local part. The response never echoes either. |
| `401` / `403`        | No admin session / not a super_admin.                                                                                                                                   |
| `404`                | No admin has this id.                                                                                                                                                   |
| `409`                | The admin was not created by a Campus sign-in (`role_source` is not `campus`, checked again under the row lock), or the target is the caller.                           |
| `503`                | The stored name or email could not be read, so the reason could not be checked. Nothing is written. See "If the check cannot run".                                      |

## What it writes

One transaction; any failure rolls all of it back. The Campus link row is locked (`FOR UPDATE`) first, the order the approval and the Campus event receiver use, so a race waits rather than deadlocks:

1. `admin_users`, in one guarded `UPDATE` (guarded on "not yet erased"):
   - `email_hash` becomes `erased:<64 random hex>`. A real hash is 64 hex characters with no `:`, so no email can ever hash to it. Every sign-in door finds the admin by this hash, so the old email no longer signs in, and a Campus first sign-in no longer matches it. Random per row because the column is unique.
   - `email_enc` becomes `erased`, which is not a decryptable token: anything that tries to decrypt it fails closed.
   - `name_enc` becomes `NULL`: the directory shows "no name on record".
   - `status` becomes `suspended`.
   - The credentials go too: any invite link, password (`password_hash`, pepper version, must-change flag) and two-step seed with its flags. Trusted devices die with the seed. `password_set_at` stays, as the credential epoch.
2. `admin_campus_links`: `session_epoch` + 1 and the BadaBhai suspension made sticky (`badabhai_suspended_at` / `_by` set if not already). Every Campus-born session is refused on its next request; the status change refuses any other. The link row stays.
3. An `audit_logs` row: `actor_type` `admin`, `actor_id` the super_admin, `action` `admin_details_erased`, `entity_type` `admin_user`, `entity_id` the erased admin, `metadata` `{ reason_code, reason_text }`.
4. `admin.action_performed` v1: `action_code` `admin_details_erased`, `target_type` `admin_session`, `target_id` the erased admin, actor the super_admin.

The erased name and email are never logged, returned, put in an event or on the audit row.

## If the person signs in from Campus again

- **The same Campus account** (same `sub`): refused. The link still exists and is BadaBhai-suspended, and nothing Campus sends clears that (ADR-0074 §4, review B5).
- **A new Campus account** for the same person (a new `sub`): a first Campus sign-in. Identity is `sub` (ADR-0074 §3) and the erased email no longer matches anything, so a new `pending` admin row is created and waits for a super_admin's approval, as for anyone else.

To undo an erasure there is nothing to restore: the person signs in from Campus with a new account and is approved again.

## If the check cannot run

A `503` repeats on every attempt when the stored name or email was encrypted under a key that is no longer in the keyring. The erasure then needs a manual path, with the owner's sign-off (as before #3243): run the same statements as one transaction against production, then record the audit row and event by hand. Ask the backend owner for the SQL; do not improvise it. A `503` from a short outage clears on retry.

## Key rotation

An erased admin's `email_enc` is the marker `erased`, not a token, so `db:reencrypt:pii` reports it as one expected `malformed` row each. See the [PII key rotation runbook](../pii-key-rotation-runbook.md).
