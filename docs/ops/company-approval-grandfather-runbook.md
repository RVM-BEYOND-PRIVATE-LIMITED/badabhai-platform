# Company approval: the one-time grandfather step (#3285)

Owner ruling 3, 17 Dec 2026. **Before** the company approval gate is switched on, mark
`verified` every company and agency that has ever published a job or has an open job now.
Without this step the gate would block every company that already posts.

Order: deploy → dry run → read the report → apply → re-run the dry run (expect `would_verify=0`)
→ apply again immediately before the switch → switch the gate on → apply once more right after.

The last two applies catch a company that publishes between the first apply and the switch.
The step is idempotent, so a repeat apply only moves companies that are new.

## What it does

- **Moves only `pending` to `verified`.** A company with no profile row reads as `pending`. The
  write creates its row, in the table its role names.
- **Never touches:**
  - `verified` (already done);
  - `rejected` and `suspended` approvals (an admin's decision; listed by id in the report);
  - an account an admin suspended (`payers.status = suspended`). Its frozen postings are
    evidence, but approving it would let it skip the gate when it is reinstated, so an admin
    decides (listed);
  - an archived account (the admin PATCH refuses it; listed);
  - a login that is an active team member of another org. That login is not a company: its
    postings count for the org's root;
  - a company with rows in both profile tables (listed; an admin decides).

  Test companies (#2755) are treated like any other; the summary counts them.

- **The write is the admin PATCH's own** (`PATCH /admin/companies/:id` with
  `verification_status: verified`):
  - the profile row;
  - an `audit_logs` row (reason `verification_review`, "grandfathered: posted before approval
    gate (#3285)");
  - `payer.company_updated` (`changed_fields: ["verification_status"]`);
  - `admin.action_performed` (`company_updated`);
  - the Campus drive-request re-stamp. A verified company's drive requests reappear in Campus's
    drive feed with a new `changed_at`, exactly as after an admin's PATCH.

  The actor is the admin named by `--admin-id`: an active `super_admin` or `ops_admin`.

- **No welcome credits are granted by this step** (an open owner question on #3285). A
  grandfathered company that meets #2750's other conditions gets them only when a new posting of
  its is approved. A posting that is already approved does not fire the check again.
- **`--apply` is one transaction.** Any failure rolls back every company, and the error names
  the company that stopped it. A second run changes nothing. "APPLIED (committed)" is printed
  only after the commit.
- **Concurrent admin edits.** A company's profile row is locked and re-read before the write,
  so an admin decision made mid-run is kept. A company with **no** profile row has nothing to
  lock: if an admin rejects it during the run, the write overwrites that. Run in a quiet window.
- **Output is ids, roles, statuses and counts only.**

## Where "ever published" is read from

The step takes the union of four sources. The report prints how many companies each source found,
and how many only that source found.

| Source             | Reads                                                                                                     | Misses                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `events` (primary) | `job_posting.created` / `.updated` with status open or paused; `.paused`; `.resumed`; `.closed` from open | rows written by SQL (seeds, the D4 converter)                                 |
| `published_at`     | the first worker-facing publish                                                                           | Campus postings held from workers (#2891); a publish whose reach build failed |
| `status`           | open or paused now; suspended from open or paused                                                         | anything no longer live                                                       |
| `agency_jobs`      | an agency's `jobs` rows (always inserted open)                                                            | —                                                                             |

## Commands (on the box)

1. Dry run with no admin named (read only, needs no flags). It also lists the admins who may
   apply, by id, role and last sign-in (IST). Your own id is normally the most recent sign-in:

   ```bash
   docker exec badabhai-api node apps/api/dist/payers/grandfather-verified/grandfather-verified-companies.cli.js
   ```

2. Set your id once in the box shell:

   ```bash
   ADMIN_ID=paste-your-admin-id-here
   ```

3. Dry run again with your id. This checks that the id is an active admin allowed to edit
   companies:

   ```bash
   docker exec badabhai-api node apps/api/dist/payers/grandfather-verified/grandfather-verified-companies.cli.js --admin-id="$ADMIN_ID"
   ```

4. Apply. This is a production write, so the flag and `OPS_ALLOW_PRODUCTION` are both
   required:

   ```bash
   docker exec -e OPS_ALLOW_PRODUCTION=grandfather-verified-companies badabhai-api node apps/api/dist/payers/grandfather-verified/grandfather-verified-companies.cli.js --apply --admin-id="$ADMIN_ID" --i-am-authorised-to-write-to-production
   ```

   The apply prints a `correlation_id`. All of the run's events carry it.

5. Run step 3 again. Expect `would_verify=0`.

## Tests

- `grandfather-verified.test.ts`: the rule, no database.
- `grandfather-verified.db.test.ts`: against Postgres with `RUN_DB_TESTS=1`, on a throwaway
  database only. It is **not** a CI gate, because the step reads and writes every company in
  the database it is pointed at.
