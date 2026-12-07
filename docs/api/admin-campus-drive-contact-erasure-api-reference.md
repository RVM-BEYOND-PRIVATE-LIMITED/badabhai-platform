# Admin: erase a campus-drive contact (`/admin/campus-drive-requests/:id/erase-contact`)

Issue #2991 (split out of #2811) · code: `apps/api/src/admin/campus-drives/*`, erase statement in `apps/api/src/campus-drives/campus-drive-contact-erasure.repository.ts` · no migration · no switch · Campus side: [Campus link v1, drive requests](campus-link-v1-api-reference.md) (`contact` becomes `null`)

## What it is for

A campus-drive request gives RVM's Campus a copy of the company's contact person: name and phone (ADR-0063, ruling R3). When that person asks BadaBhai to erase their details (DPDP) and has no BadaBhai login to do it themselves, an admin erases them here. The request itself stays: its dates, status and Campus reference belong to the company and the placement team.

## Access

`AdminAuthGuard` + `AdminRolesGuard`, capability **`manage_companies`**: `super_admin` and `ops_admin`, the same roles that can take a company off the platform (`POST /admin/companies/:id/archive`). `support` and `analyst` get `403`; no session gets `401`.

## `POST /admin/campus-drive-requests/:id/erase-contact`

`:id` is the drive request's id (uuid).

```json
{ "reason_text": "The person named on this request asked us by letter to erase their details" }
```

- `reason_text` (required): 15–500 characters, no email, phone or other hard identifier (the shared admin reason rule). It must not contain the contact's name either: any part of the name of 3 or more characters, as a whole word, in any case. The reason is stored on `audit_logs`, which no erasure reaches, so it must not keep what this route removes.
- The body is strict: any other field is a `400`. The admin is the session's.

`200`:

```json
{ "campus_drive_request_id": "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", "changed": true }
```

| Status               | When                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200 changed: true`  | The contact was erased.                                                                                                                                                          |
| `200 changed: false` | The contact was already erased (by this route, or because the login that typed it was deleted). Nothing is written: no audit row, no event, no new `updated_at`. Safe to repeat. |
| `400`                | Bad id, bad or missing reason, a reason with a hard identifier, or a reason that names the contact. The response never echoes the name.                                          |
| `401` / `403`        | No admin session / a role without `manage_companies`.                                                                                                                            |
| `404`                | No request has this id.                                                                                                                                                          |

## What it writes

One transaction, after a row lock on the request (two erasures of one request run one after the other):

1. an `audit_logs` row: `actor_type` `admin`, `actor_id` the admin, `action` `campus_drive_contact_erased`, `entity_type` `campus_drive_request`, `entity_id` the request, `metadata` `{ reason_text, payer_id }`. No contact data;
2. `campus_drive.contact_erased` v1 (`campus_drive_request_id`, `payer_id`), actor the admin;
3. `admin.action_performed` (`action_code` `campus_drive_contact_erased`, `target_type` `campus_drive_request`, `target_id` the request);
4. last, the erase: `contact_name_enc` and `contact_phone_enc` set to `NULL`, `contact_erased_at` and `updated_at` stamped. This is the state `cdr_contact_chk` allows for an erased contact.

The erased values are never logged, returned or put in an event. The log line names the request and the admin by id prefix only.

## What Campus sees

Nothing changes in the feed's contract. Because `updated_at` moved, Campus's next pull of `GET internal/campus/v1/drive-requests` (from its last `changed_at`) carries the request again with `contact: null`, and Campus drops its own copy, as it already does for a deleted login's contacts.
