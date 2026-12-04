# Student move consent: worker API (#3125)

For the worker app's consent screen and linked-account notice (#3126). ADR-0067, amendment of 3 Dec 2026. Code: `apps/api/src/student-move/student-move-consent*.ts`; table `student_move_consents` (migration `0203`).

All three routes are worker-authed (the session's worker, never a body id). They answer `404` while `STUDENT_MOVE_CONSENT_ENABLED` is off, and `503` with it on and the migration not applied.

## Two kinds of move (#3127)

| Who                                              | Screen opened from                           | `for` on GET             | Text version          |
| ------------------------------------------------ | -------------------------------------------- | ------------------------ | --------------------- |
| An RVM student or alumnus                        | the move invitation                          | absent, or `rvm_student` | `student_move_v1`     |
| A Campus candidate who is **not** an RVM student | the Campus nudge "Get more jobs on BadaBhai" | `campus_candidate`       | `campus_candidate_v1` |

Each kind has its own text, and each reads only its own consent: agreeing to one never moves him as the other. The outside-candidate kind also needs `CAMPUS_CANDIDATE_MOVE_ENABLED`; while it is off, `GET ?for=campus_candidate` and an Agree with `campus_candidate_v1` are `404`.

## `GET /student-move/consent[?for=rvm_student|campus_candidate]`

Any other query value or parameter is `400`.

```json
{
  "text_version": "student_move_v1",
  "consent": { "text_version": "student_move_v1", "accepted_at": "2026-12-04T05:00:00.000Z" },
  "linked_at": "2026-12-05T10:00:00.000Z"
}
```

- `text_version`: the text the app must show, and send back on Agree.
- `consent`: his live consent, or `null` (never given, or withdrawn).
- `linked_at`: when his Campus record was linked to this account, or `null`. Show "Your RVM Campus profile is now linked" once when it turns non-null (the app remembers that it showed it).

## `POST /student-move/consent` (Agree)

Body `{"text_version": "student_move_v1"}`, or `{"text_version": "campus_candidate_v1"}` for an outside candidate. Only each kind's current version is accepted; anything else, or any other field, is `400`. The version names the kind.

`201` `{"text_version": "…", "accepted_at": "…", "created": true}`. A repeat while his consent to the same text is live returns that consent with `created: false` and writes nothing.

The row records who (the worker), when (`accepted_at`), which text, plus the hashed IP and the user agent.

**Not now** writes nothing: the app simply does not call this route.

## `POST /student-move/consent/withdraw`

`200` `{"withdrawn": true}` (or `false` when nothing was live). It withdraws both kinds. The import moves nothing more for him. What already moved is his BadaBhai data.

A suspended worker cannot call it; `POST /consent/withdraw` (every consent) stays open to him.

## When the move happens

Not on Agree. The import CLI (`docs/api/student-import-cli.md`) runs later and links every student who qualifies and has agreed. Until then `linked_at` stays `null`.
