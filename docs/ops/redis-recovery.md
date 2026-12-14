# Redis recovery: what is lost, and how to get back

> The production box runs one box-local Redis (`badabhai-redis`, the compose `redis`
> service, volume `badabhai_redisdata`), by decision (CD-1a). There is no replica and no
> managed Redis. This page is the recovery plan that goes with that decision. For worker
> sessions in depth, see [Staging Session Durability](./staging-session-durability.md).

## 1. What lives in it

| What                                                                                                                        | Where it is written                                                                                                                        | If the keyspace is lost                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker sessions and refresh tokens (`session:*`, `refresh:*`, `refresh_family:*`, `worker_sessions:*`, `worker_families:*`) | `apps/api/src/auth/session.service.ts`                                                                                                     | Every worker is signed out. The app shows "PIN sahi nahi" for a correct PIN. Recovery is a fresh OTP login, or Forgot PIN, which returns a new session. Nothing can be restored server-side. |
| Admin sessions, MFA state, trusted devices and attempt lockouts                                                             | `apps/api/src/admin/admin-session.service.ts`, `admin-mfa.store.ts`, `admin-trusted-device.service.ts`, `admin-attempt-lockout.service.ts` | Every admin signs in again and re-trusts their device. Lockout counts start from zero.                                                                                                       |
| Rate-limit counters                                                                                                         | `apps/api/src/common/rate-limit/`                                                                                                          | The counters start from zero. Limits are briefly looser and then fill up again.                                                                                                              |
| BullMQ: 27 queues, with their repeating schedules and their waiting jobs                                                    | `apps/api/src/queue/queue.constants.ts`; each processor                                                                                    | See section 3.                                                                                                                                                                               |

Postgres (Supabase) holds everything else and is not affected.

## 2. First checks

Run these on the box:

```bash
docker ps --filter name=badabhai-redis                  # is it running?
docker exec badabhai-redis redis-cli PING               # PONG only says it is up, not that data survived
docker exec badabhai-redis redis-cli DBSIZE             # a few keys or none = the keyspace was lost
docker exec badabhai-redis redis-cli EXISTS deploy:canary   # 0 = the deploy's wipe alarm (CD-7)
docker exec badabhai-redis redis-cli CONFIG GET appendonly           # must be yes
docker exec badabhai-redis redis-cli CONFIG GET maxmemory-policy     # must be noeviction
```

Then pick the case below.

## 3. The cases

### A. Redis stopped, and the volume is intact

Start it again: `docker start badabhai-redis`. On start it replays its append-only file
(`--appendonly yes`, `--appendfsync everysec`), so at most about one second of writes is lost.
Check `DBSIZE` and `deploy:canary` again.

If it will not start and the log mentions a bad AOF:

1. Copy `/data/appendonlydir` aside first. The volume is `badabhai_redisdata`.
2. Run `redis-check-aof --fix` on the manifest in that folder.
3. Start it again.

The fix truncates the file at the first broken record, so only the writes after that record are lost.

### B. The keyspace is gone

This happens with a new box, a deleted volume, `down -v`, or a renamed deploy folder (see
[Staging Session Durability §2](./staging-session-durability.md#2-what-actually-destroys-it)).

1. Make sure Redis is up, with `appendonly yes` and `noeviction`. The next deploy asserts both.
2. **Restart the api:** `docker restart badabhai-api`. Every repeating job registers its
   schedule again when the api boots (`upsertJobScheduler` in each processor's bootstrap).
   Until the api restarts, those sweeps do not run.
3. Tell workers and admins they need to sign in again. Worker sign-in is by OTP, or Forgot PIN.
4. Expect the deploy's CD-7 canary warning once on the next deploy.

**The sweeps come back by themselves after step 2.** They are repeating jobs that read their
work from Postgres on each run, so nothing they were due to do is lost, only delayed. They are:

- account deletion, chat abandonment and companion history
- candidate index, numbers weekly and agency twin sync
- credit lot expiry, credit balance audit and Razorpay reconcile
- outbound signals, managed hiring, still looking, and reach desk deadline / widen expiry
- resume import sweep, learn labels, AI jobs retention, flow check and flow synthetic run

**One-off jobs that were waiting are lost.** They are added by a request or an event, and no
sweep re-creates them:

- resume render and resume generate
- resume import parse
- profile extraction and voice transcription
- push sends
- pace
- referral bonus

What each loss means:

- **The work is not done until the same action happens again.** For example, the worker re-saves,
  re-imports or re-sends.
- **Push sends:** the notification is simply not delivered.
- **Referral bonus:** the evaluation is idempotent. It re-reads both legs from the database and
  the accrual is `ON CONFLICT DO NOTHING`. A lost job means the bonus waits for that invited
  worker's next profile confirm or unlock. It is safe to enqueue again by hand.

### C. The box itself is gone

Re-provision it, then deploy. The deploy starts Redis before the api, so case B then applies in full.

## 4. Why not a managed or replicated Redis

It is not ruled out. It was not chosen because:

- **It would add cost and a network hop** to every session lookup.
- **Workers can recover by themselves today.** Recovery means signing in again (OTP or
  Forgot PIN), not lost data. The money paths that use Redis either sweep from Postgres
  (credit expiry, Razorpay reconcile, credit audit) or are idempotent (referral bonus).
- **The likely failures are already guarded.** The things most likely to wipe this Redis are
  operator commands, and those are caught by the deploy's guards (CD-7: AOF, noeviction,
  canary; and the compose project-name check).

Revisit this if:

- the box needs a second api instance, or
- a session wipe ever costs more than a re-login.
