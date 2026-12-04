import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { sqlStateOf } from "../common/db-error";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { SERVER_CONFIG } from "../config/config.module";
import {
  consentPathOf,
  CURRENT_CONSENT_VERSION_BY_PATH,
  StudentMoveConsentRepository,
  type MoveConsentPath,
  type StudentMoveConsentVersion,
} from "./student-move-consent";
import {
  campusCandidateMoveEnabled,
  studentMoveConsentEnabled,
  type CampusCandidateMoveConfig,
  type StudentMoveConsentConfig,
} from "./student-move.flag";

const UNDEFINED_TABLE = "42P01";

/** What the worker app reads to decide whether to show the consent screen or the linked notice. */
export interface StudentMoveConsentState {
  /** The text version the app must show (and send back on Agree). */
  readonly text_version: StudentMoveConsentVersion;
  /** His live consent, or null (never given, or withdrawn). */
  readonly consent: { readonly text_version: string; readonly accepted_at: string } | null;
  /** When his Campus record was linked to this account, or null (not yet). */
  readonly linked_at: string | null;
}

/**
 * #3125 — the student's own consent to the move, for the worker app's consent screen (#3126).
 *
 *   - `state`: the current text version, his live consent and whether his Campus record is linked;
 *   - `accept`: Agree. One append-only row (who: the session's worker; when; which text). Only the
 *     current text version is accepted, so a row always names the text the app showed;
 *   - `withdraw`: every live row stamped. The import holds him from then on (nothing more moves);
 *     what already moved stays his BadaBhai data, which he edits like any other.
 *
 * "Not now" writes nothing: the app simply does not call `accept`.
 *
 * TWO PATHS (#3127). `rvm_student` (the default) is an RVM student's move; `campus_candidate` is a
 * Campus candidate who is not an RVM student, nudged to BadaBhai. Each has its own text, and each
 * path's state reads only its own consents. The candidate path also needs
 * CAMPUS_CANDIDATE_MOVE_ENABLED: off, it is a 404 like everything else is with the main switch off.
 *
 * Everything answers 404 while STUDENT_MOVE_CONSENT_ENABLED is off (nothing names the table), and
 * 503 with it on and the table missing.
 */
@Injectable()
export class StudentMoveConsentService {
  private readonly logger = new Logger(StudentMoveConsentService.name);
  private readonly enabled: boolean;
  private readonly candidateEnabled: boolean;

  constructor(
    private readonly repo: StudentMoveConsentRepository,
    private readonly pii: PiiCryptoService,
    @Optional()
    @Inject(SERVER_CONFIG)
    config?: StudentMoveConsentConfig & CampusCandidateMoveConfig,
  ) {
    this.enabled = studentMoveConsentEnabled(config);
    this.candidateEnabled = campusCandidateMoveEnabled(config);
  }

  async state(
    workerId: string,
    path: MoveConsentPath = "rvm_student",
  ): Promise<StudentMoveConsentState> {
    this.assertLive(path);
    try {
      const [live, linkedAt] = await Promise.all([
        this.repo.live(workerId, path),
        this.repo.linkedAt(workerId),
      ]);
      return {
        text_version: CURRENT_CONSENT_VERSION_BY_PATH[path],
        consent: live
          ? { text_version: live.textVersion, accepted_at: live.acceptedAt.toISOString() }
          : null,
        linked_at: linkedAt ? linkedAt.toISOString() : null,
      };
    } catch (err) {
      throw this.missingTableAs503(err);
    }
  }

  /** Agree. Idempotent per text: a live consent to the same text is returned, not duplicated. */
  async accept(
    workerId: string,
    textVersion: StudentMoveConsentVersion,
    ip: string | undefined,
    userAgent: string | undefined,
  ): Promise<{ text_version: string; accepted_at: string; created: boolean }> {
    // The body schema accepts only current texts, so every accepted version has a path.
    const path = consentPathOf(textVersion) ?? "rvm_student";
    this.assertLive(path);
    try {
      const live = await this.repo.live(workerId, path);
      if (live && live.textVersion === textVersion) {
        return {
          text_version: live.textVersion,
          accepted_at: live.acceptedAt.toISOString(),
          created: false,
        };
      }
      const row = await this.repo.record({
        workerId,
        textVersion,
        ipHash: ip ? this.pii.hashIp(ip) : null,
        userAgent: userAgent ?? null,
      });
      return {
        text_version: row.textVersion,
        accepted_at: row.acceptedAt.toISOString(),
        created: true,
      };
    } catch (err) {
      throw this.missingTableAs503(err);
    }
  }

  async withdraw(workerId: string): Promise<{ withdrawn: boolean }> {
    this.assertLive();
    try {
      return { withdrawn: (await this.repo.withdraw(workerId)) > 0 };
    } catch (err) {
      throw this.missingTableAs503(err);
    }
  }

  private assertLive(path: MoveConsentPath = "rvm_student"): void {
    if (!this.enabled) throw new NotFoundException();
    if (path === "campus_candidate" && !this.candidateEnabled) throw new NotFoundException();
  }

  private missingTableAs503(err: unknown): unknown {
    if (sqlStateOf(err) === UNDEFINED_TABLE) {
      this.logger.error(
        `student_move_consents missing (sqlstate=${UNDEFINED_TABLE}); apply its migration`,
      );
      return new ServiceUnavailableException();
    }
    return err;
  }
}
