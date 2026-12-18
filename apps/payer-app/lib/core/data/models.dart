import 'package:equatable/equatable.dart';

import '../session/app_session.dart';
import '../util/name_mask.dart';

/// PII-free, swappable DTOs for the payer app. These mirror the sample-data
/// arrays in the Payer App kit's `.dc.html` script block and are the binding
/// surface for the real API later. The masked/redacted projection of a
/// candidate is computed at the presentation layer from [Candidate]; the feed
/// never ships a real name to a card until a paid unlock flips `unlocked`.

/// Soft, non-numeric fit signal — "Strong fit" / "Good fit" or none. NEVER a
/// score and NEVER a demographic. Relevance sorts the feed; money never ranks.
enum FitLabel { strong, good, none }

extension FitLabelX on FitLabel {
  String? get label => switch (this) {
        FitLabel.strong => 'Strong fit',
        FitLabel.good => 'Good fit',
        FitLabel.none => null,
      };
}

/// A candidate as the payer sees them. Real identity ([name], [phone]) is only
/// surfaced on the Reveal screen after [unlocked] is true; in the feed the card
/// renders a redacted name and "••" avatar. No gender/age/caste/religion field
/// exists on this model by construction.
class Candidate extends Equatable {
  const Candidate({
    required this.id,
    required this.name,
    required this.trade,
    required this.skill,
    required this.exp,
    required this.loc,
    required this.avail,
    required this.hot,
    required this.fit,
    required this.phone,
    this.unlocked = false,
  });

  final int id;
  final String name;
  final String trade;
  final String skill;
  final String exp;
  final String loc;
  final String avail;
  final bool hot;
  final FitLabel fit;
  final String phone;
  final bool unlocked;

  Candidate copyWith({bool? unlocked}) => Candidate(
        id: id,
        name: name,
        trade: trade,
        skill: skill,
        exp: exp,
        loc: loc,
        avail: avail,
        hot: hot,
        fit: fit,
        phone: phone,
        unlocked: unlocked ?? this.unlocked,
      );

  @override
  List<Object?> get props => <Object?>[
        id,
        name,
        trade,
        skill,
        exp,
        loc,
        avail,
        hot,
        fit,
        phone,
        unlocked
      ];
}

/// Lifecycle of a job posting — drives the status pill + row dimming.
enum JobStatus { live, filled, review }

extension JobStatusX on JobStatus {
  String get label => switch (this) {
        JobStatus.live => 'Active',
        JobStatus.filled => 'Quota reached',
        JobStatus.review => 'In review',
      };
}

/// #2746 — who sees a company posting. The wire tokens are closed.
enum JobAudience {
  badabhaiWorkers('badabhai_workers'),
  rvmStudents('rvm_students'),
  both('both');

  const JobAudience(this.wire);

  final String wire;

  /// The RVM part — targeting and a review apply only to these.
  bool get hasRvm => this != JobAudience.badabhaiWorkers;

  static JobAudience? fromWire(String? wire) {
    for (final JobAudience audience in JobAudience.values) {
      if (audience.wire == wire) return audience;
    }
    return null;
  }

  /// The label the company reads.
  String get label => switch (this) {
        JobAudience.badabhaiWorkers => 'BadaBhai workers',
        JobAudience.rvmStudents => 'RVM students',
        JobAudience.both => 'Both',
      };
}

/// #2746 — the placement team's decision on the RVM part of a posting.
class RvmReview extends Equatable {
  const RvmReview({required this.state, this.reason, this.reviewedAt});

  factory RvmReview.fromJson(Map<String, dynamic> row) => RvmReview(
        state: row['state'] as String? ?? 'pending',
        reason: row['reason'] as String?,
        reviewedAt: row['reviewed_at'] as String?,
      );

  final String state;
  final String? reason;
  final String? reviewedAt;

  String get label => switch (state) {
        'approved' => 'Approved',
        'rejected' => 'Rejected',
        _ => 'Pending review',
      };

  @override
  List<Object?> get props => <Object?>[state, reason, reviewedAt];
}

/// `GET /payer/job-postings/audience-options`.
class AudienceBranchOption extends Equatable {
  const AudienceBranchOption({required this.id, required this.label});

  factory AudienceBranchOption.fromJson(Map<String, dynamic> row) =>
      AudienceBranchOption(
        id: (row['id'] as num?)?.toInt() ?? 0,
        label: row['label'] as String? ?? '',
      );

  final int id;
  final String label;

  @override
  List<Object?> get props => <Object?>[id, label];
}

class AudienceCourseOption extends Equatable {
  const AudienceCourseOption({required this.id, required this.label});

  factory AudienceCourseOption.fromJson(Map<String, dynamic> row) =>
      AudienceCourseOption(
        id: row['id'] as String? ?? '',
        label: row['label'] as String? ?? '',
      );

  final String id;
  final String label;

  @override
  List<Object?> get props => <Object?>[id, label];
}

class AudienceOptions extends Equatable {
  const AudienceOptions({
    required this.audiences,
    required this.branches,
    required this.courses,
  });

  factory AudienceOptions.fromJson(Map<String, dynamic> row) => AudienceOptions(
        audiences: (row['audiences'] as List<dynamic>? ?? const <dynamic>[])
            .map((dynamic value) => JobAudience.fromWire(value as String?))
            .whereType<JobAudience>()
            .toList(growable: false),
        branches: (row['branches'] as List<dynamic>? ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(AudienceBranchOption.fromJson)
            .toList(growable: false),
        courses: (row['courses'] as List<dynamic>? ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(AudienceCourseOption.fromJson)
            .toList(growable: false),
      );

  final List<JobAudience> audiences;
  final List<AudienceBranchOption> branches;
  final List<AudienceCourseOption> courses;

  @override
  List<Object?> get props => <Object?>[audiences, branches, courses];
}

class JobPosting extends Equatable {
  const JobPosting({
    required this.title,
    required this.band,
    required this.filled,
    required this.quota,
    required this.applicants,
    required this.unlocks,
    required this.status,
    required this.verified,
    required this.boosted,
    this.id,
    this.locationLabel,
    this.createdAt,
    this.wireStatus,
    this.disclosuresCount = 0,
    this.description,
    this.city,
    this.area,
    this.payMin,
    this.payMax,
    this.payType,
    this.minExperienceYears,
    this.maxExperienceYears,
    this.benefits,
    this.requirements,
    this.shift,
    this.neededBy,
    this.roleKind,
    this.matchSkillIds = const <String>[],
    this.tradeLevel,
    this.tradeAnswers,
    this.audience,
    this.rvmBranchIds = const <int>[],
    this.rvmCourseIds = const <String>[],
    this.rvmReview,
  });

  final String title;
  final String band;
  final int filled;
  final int quota;
  final int applicants;
  final int unlocks;
  final JobStatus status;
  final bool verified;
  final bool boosted;

  // --- Optional fields the REAL API row carries (additive, default null so the
  // mock constructors are unchanged). The server row has NO quota/applicants/
  // verified/boost (MISSING per the API map) — those keep their model defaults.
  /// Opaque job-posting id from `GET /payer/job-postings` (`null` in the mock).
  final String? id;

  /// "Pimpri, Pune" style label from the API row (`null` in the mock).
  final String? locationLabel;

  /// ISO timestamp from the API row (`null` in the mock).
  final String? createdAt;

  /// Raw lifecycle string from the company `/payer/job-postings` row
  /// (`'draft'|'open'|'paused'|'closed'`). `null` in the mock. The REAL My-jobs
  /// card renders its pill + picks legal lifecycle actions off THIS (the
  /// 3-value [JobStatus] enum has no `draft`/`paused`/`closed` split).
  final String? wireStatus;

  /// How many résumés the payer has downloaded for this posting
  /// (`disclosures_count` from the enriched API row) — a truthful per-posting
  /// engagement count. 0 in the mock and for a posting with no downloads.
  final int disclosuresCount;

  // --- The WORKER-VISIBLE display fields the payer row really carries --------
  // `GET /payer/job-postings(/:id)` returns the full posting row — city, area,
  // the ₹ band + its pay_type, the experience window, shift, needed_by,
  // description, benefits/requirements and match_skill_ids (see
  // `toJobPostingApi`) — but the app used to parse none of them, so the company
  // edit form had nothing to prefill and told the payer they were "not editable
  // here". Parsed here so the edit screen can show what is stored instead of
  // guessing, and so the post flow can tell which of them the create route
  // actually persisted (#1653 made create accept the whole set; an OLDER
  // deployment still strips some, which is what the post flow repairs).

  /// Free-text posting description (`description`), or null when unset.
  final String? description;

  /// Coarse city bucket (`city`) — never an address. Null when unset.
  final String? city;

  /// Coarse locality bucket (`area`, e.g. "Chakan") — never an address, and
  /// never derived from [locationLabel] (the server keeps that wall on purpose).
  /// Null when unset.
  final String? area;

  /// Monthly ₹ band ends (`pay_min`/`pay_max`, whole rupees). Null when unset.
  final int? payMin;
  final int? payMax;

  /// What the ₹ band MEANS — `in_hand | gross | ctc` (`pay_type`, #1648), or
  /// null when the poster did not say. NEVER defaulted: a guessed net-vs-gross
  /// is worse for the worker than no claim at all, so a null renders no pill.
  final String? payType;

  /// Experience window in years (`min_experience_years`/`max_experience_years`).
  /// Null when unset.
  final int? minExperienceYears;
  final int? maxExperienceYears;

  /// Worker-visible chips shown VERBATIM (`benefits`/`requirements`).
  ///
  /// NULL vs EMPTY is load-bearing and deliberately preserved: the column is
  /// jsonb with NO default, so `null` = "nothing stated" and `[]` = "an empty
  /// list was stored". The edit form needs that difference to tell an untouched
  /// list from one the payer cleared.
  final List<String>? benefits;
  final List<String>? requirements;

  /// `day | night | rotational` (`shift`), or null when unset.
  final String? shift;

  /// `immediate | soon | flexible` (`needed_by`), or null when unset.
  final String? neededBy;

  /// The declared role kind (`role_kind`, one of [kJobRoleKinds]) — display /
  /// classification only. It picks the role illustration on the worker's card;
  /// null renders the generic art.
  final String? roleKind;

  /// The closed-set demand skills the posting asks for (`match_skill_ids`).
  /// EMPTY means the posting materialises no reach — it can match no worker.
  final List<String> matchSkillIds;

  /// Migration 0141 — the display-only ladder rung, or null.
  final String? tradeLevel;

  /// Migration 0141 — the poster's chip answers, or null. Keys/values are the
  /// role pack's closed slugs; the API validates them before storing.
  final Map<String, List<String>>? tradeAnswers;

  // --- #2746 — audience, RVM targeting and review ---------------------------
  // Present only while the `job_audience` switch is on for the company, or when
  // the stored audience is not the default. `null` means "BadaBhai workers".
  final JobAudience? audience;
  final List<int> rvmBranchIds;
  final List<String> rvmCourseIds;
  final RvmReview? rvmReview;

  double get progress => quota == 0 ? 0 : filled / quota;
  int get pct => (progress * 100).round();

  @override
  List<Object?> get props => <Object?>[
        title,
        band,
        filled,
        quota,
        applicants,
        unlocks,
        status,
        verified,
        boosted,
        id,
        locationLabel,
        createdAt,
        wireStatus,
        disclosuresCount,
        description,
        city,
        area,
        payMin,
        payMax,
        payType,
        minExperienceYears,
        maxExperienceYears,
        benefits,
        requirements,
        shift,
        neededBy,
        roleKind,
        matchSkillIds,
        tradeLevel,
        tradeAnswers,
        audience,
        rvmBranchIds.join(','),
        rvmCourseIds.join(','),
        rvmReview,
      ];
}

/// The COMPANY posting fields `PATCH /payer/job-postings/:id` may UNSET through
/// its `clear` list (#1652) — the server's `CLEARABLE_POSTING_FIELDS`, mirrored
/// as a CLOSED set so the app can never name a NOT NULL column (role title,
/// vacancy band) or a server-resolved one (the skill sets).
///
/// `clear` exists because the PATCH is value-or-absent: an omitted key leaves
/// the stored value alone, so without it a saved value could be changed but
/// never removed. [wire] is the exact name the route accepts AND the body key it
/// must never share a request with — a body that both sets and clears one field
/// is a 400. The enum is never rendered.
enum JobPostingClearField {
  locationLabel('location_label'),
  description('description'),
  city('city'),
  area('area'),
  payMin('pay_min'),
  payMax('pay_max'),
  payType('pay_type'),
  minExperienceYears('min_experience_years'),
  maxExperienceYears('max_experience_years'),
  shift('shift'),
  neededBy('needed_by'),
  benefits('benefits'),
  requirements('requirements'),

  /// Migration 0131 (#1840) — `job_postings.role_kind` is nullable, so "no role
  /// picked" is clearable. The app does not surface the role yet; the name is
  /// here so this set stays equal to the server's.
  roleKind('role_kind'),

  /// Migration 0141 - both nullable.
  tradeLevel('trade_level'),
  tradeAnswers('trade_answers');

  const JobPostingClearField(this.wire);

  /// The field's name on the wire (`clear: [wire]`).
  final String wire;
}

/// Direction of an unlock-ledger entry — drives the +/- mono colour.
enum LedgerDirection { credit, debit }

class LedgerEntry extends Equatable {
  const LedgerEntry({
    required this.label,
    required this.amount,
    required this.direction,
  });

  final String label;

  /// Pre-formatted mono amount ("+200" / "−1").
  final String amount;
  final LedgerDirection direction;

  @override
  List<Object?> get props => <Object?>[label, amount, direction];
}

/// The agency's referral link + funnel counts. The link is the one part of this
/// supply surface with a real backend (`POST /payer/agency/invites` →
/// `{code, link}`); the funnel mirrors `GET /payer/agency/referrals/summary`.
/// The kit shows only the link + QR; counts are kept for the later binding pass.
class ReferralLink extends Equatable {
  const ReferralLink({
    required this.code,
    required this.url,
  });

  /// The invite code, e.g. "APEX-7K2".
  final String code;

  /// The shareable URL shown in mono + encoded into the QR ("badabhai.in/r/…").
  final String url;

  @override
  List<Object?> get props => <Object?>[code, url];
}

/// One explainable ranking signal from the reach core — mirrors the API's
/// `ScoreComponentDto` (`{signal, raw, weight, reason}`). Only [reason] (human,
/// qualitative) is ever shown; [raw]/[weight] are never rendered as a number.
class ApplicantSignal extends Equatable {
  const ApplicantSignal({
    required this.signal,
    required this.raw,
    required this.weight,
    required this.reason,
  });

  final String signal;
  final double raw;
  final double weight;
  final String reason;

  @override
  List<Object?> get props => <Object?>[signal, raw, weight, reason];
}

/// One FACELESS applicant row from `GET /payer/reach/jobs/:jobId/applicants`
/// (the REAL, per-job feed). PII-free by construction: there is NO name, phone,
/// skill list, or numeric fit — only an opaque [workerId] plus coarse,
/// non-identifying facets. The card derives a [maskedLabel] from the UUID and up
/// to a couple of SOFT signal chips from [components]; a paid unlock (real UUID)
/// is the only path to a relay handle.
class Applicant extends Equatable {
  const Applicant({
    required this.workerId,
    required this.rank,
    required this.score,
    required this.hot,
    required this.pushEligible,
    this.components = const <ApplicantSignal>[],
    this.experienceBand,
    this.tradeLabel,
    this.cityLabel,
    this.matchTier,
    this.effectiveTier,
    this.skillMonths,
    this.industryMonths,
    this.matchedSkillLabel,
    this.lastWorkedAt,
    this.levelFit,
    this.notRecentlyActive = false,
    this.source,
    this.firstName,
    this.tradeLine,
    this.expectedSalary,
    this.machines,
    this.area,
    this.lastActiveOn,
    this.hasFacts = false,
    this.unlocked = false,
    this.unlockId,
  });

  /// Opaque worker UUID — the id sent to `POST /payer/unlocks` (NOT a mock int).
  final String workerId;
  final int rank;

  /// Relevance score from the deterministic RANK core. Sorts the feed; NEVER
  /// shown to the payer as a number (money never ranks, scores never render).
  final double score;
  final bool hot;
  final bool pushEligible;
  final List<ApplicantSignal> components;
  final String? experienceBand;
  final String? tradeLabel;
  final String? cityLabel;

  // --- Match V1 facets (additive, all nullable). The deterministic matcher may
  // enrich a per-job applicant row with a tier + coarse tenure/skill context.
  // Absent on legacy rows → null. PII-free (bands/labels only, never a name).
  /// Match tier: 1 = direct skill match, 2 = reached via a related skill.
  final int? matchTier;

  /// Effective tier after any per-posting adjustment (may differ from
  /// [matchTier]); null when the row carries no effective tier.
  final int? effectiveTier;

  /// Months of experience on the matched skill (coarse tenure signal).
  final int? skillMonths;

  /// Months of experience in the matched industry (coarse tenure signal).
  final int? industryMonths;

  /// Human label of the skill this applicant matched on (display only).
  final String? matchedSkillLabel;

  /// ISO timestamp / coarse "last worked" marker for the matched skill.
  final String? lastWorkedAt;

  /// "Level needed" fit (#2548, ADR-0061): `meets | not_confirmed | below`, or
  /// null when the list has no level sort (flag off, "Any level", or a trade
  /// outside the 4). Display only — the server's order is authoritative.
  final String? levelFit;

  /// #2753 item 7 — the server's "not recently active" mark. Present only
  /// while `WORKER_ACTIVITY_ENABLED` is on; absent reads as false. A MARK,
  /// never a filter: the feed's order and membership are the server's.
  final bool notRecentlyActive;

  /// #2747 — `rvm_student` | `badabhai_worker`. A label only; never a filter or an order.
  final String? source;

  /// #2747 — the six facts before paying, present together only while the part is on for the
  /// company. Each may be null ("not given"); [hasFacts] is true EVEN when all six are null.
  final String? firstName;
  final String? tradeLine;
  final String? expectedSalary;
  final List<String>? machines;
  final String? area;
  final String? lastActiveOn;
  final bool hasFacts;

  final bool unlocked;

  /// The granted unlock id (set once a paid unlock succeeds) — carried so the
  /// Reveal screen can fetch the relay handle without a second unlock.
  final String? unlockId;

  /// True when this applicant surfaced via a RELATED skill (tier 2), not a
  /// direct skill match — lets the card badge "via related skill".
  bool get viaRelated => matchTier == 2;

  /// Masked, PII-free label derived from the opaque UUID — e.g. "Worker ••3f9a".
  /// Never a real name. Used on the faceless feed card + the unlock dialog. One
  /// derivation for every faceless card ([NameMask.workerLabel]).
  String get maskedLabel => NameMask.workerLabel(workerId);

  /// Up to [max] SOFT signal chips synthesized from the ranking reasons. Only
  /// the qualitative `reason` text — never a raw/weight number or a score.
  List<String> softSignals({int max = 2}) => components
      .map((ApplicantSignal s) => s.reason)
      .where((String reason) => reason.trim().isNotEmpty)
      .take(max)
      .toList(growable: false);

  Applicant copyWith({bool? unlocked, String? unlockId}) => Applicant(
        workerId: workerId,
        rank: rank,
        score: score,
        hot: hot,
        pushEligible: pushEligible,
        components: components,
        experienceBand: experienceBand,
        tradeLabel: tradeLabel,
        cityLabel: cityLabel,
        matchTier: matchTier,
        effectiveTier: effectiveTier,
        skillMonths: skillMonths,
        industryMonths: industryMonths,
        matchedSkillLabel: matchedSkillLabel,
        lastWorkedAt: lastWorkedAt,
        levelFit: levelFit,
        notRecentlyActive: notRecentlyActive,
        source: source,
        firstName: firstName,
        tradeLine: tradeLine,
        expectedSalary: expectedSalary,
        machines: machines,
        area: area,
        lastActiveOn: lastActiveOn,
        hasFacts: hasFacts,
        unlocked: unlocked ?? this.unlocked,
        unlockId: unlockId ?? this.unlockId,
      );

  @override
  List<Object?> get props => <Object?>[
        workerId,
        rank,
        score,
        hot,
        pushEligible,
        components,
        experienceBand,
        tradeLabel,
        cityLabel,
        matchTier,
        effectiveTier,
        skillMonths,
        industryMonths,
        matchedSkillLabel,
        lastWorkedAt,
        levelFit,
        notRecentlyActive,
        source,
        firstName,
        tradeLine,
        expectedSalary,
        machines,
        area,
        lastActiveOn,
        hasFacts,
        unlocked,
        unlockId,
      ];
}

/// Result of `POST /payer/unlocks`. The neutral DENY (HTTP 200
/// `{status:"unavailable"}` — no credit / already / capped) is a TYPED variant,
/// never an exception, so the UI can show the neutral "couldn't unlock" path
/// without inventing a reason. A grant requires the real [unlockId] on the wire
/// — the status string alone is never trusted.
class UnlockResult extends Equatable {
  const UnlockResult.granted({
    required this.unlockId,
    this.expiresAt,
    this.creditsCharged,
    this.openUntil,
  })  : available = true,
        creditsNeeded = null,
        creditsAvailable = null,
        limit = null,
        dailyLimit = null;

  /// #2750 — the honest refusal for a company under the credit rules. Nothing was
  /// opened, debited or read about the worker; it says only what the payer cannot afford.
  const UnlockResult.insufficient({
    required this.creditsNeeded,
    required this.creditsAvailable,
  })  : available = false,
        unlockId = null,
        expiresAt = null,
        creditsCharged = null,
        limit = null,
        dailyLimit = null,
        openUntil = null;

  /// #2750 part D — the worker hit his weekly opening limit; nothing was charged.
  const UnlockResult.weekLimit()
      : available = false,
        unlockId = null,
        expiresAt = null,
        creditsCharged = null,
        creditsNeeded = null,
        creditsAvailable = null,
        limit = 'week',
        dailyLimit = null,
        openUntil = null;

  /// #2750 part D — an agency hit its IST-day opening limit; nothing was charged.
  const UnlockResult.dailyLimitReached(this.dailyLimit)
      : available = false,
        unlockId = null,
        expiresAt = null,
        creditsCharged = null,
        creditsNeeded = null,
        creditsAvailable = null,
        limit = 'day',
        openUntil = null;

  const UnlockResult.unavailable()
      : available = false,
        unlockId = null,
        expiresAt = null,
        creditsCharged = null,
        creditsNeeded = null,
        creditsAvailable = null,
        limit = null,
        dailyLimit = null,
        openUntil = null;

  final bool available;
  final String? unlockId;
  final String? expiresAt;

  /// #2750 — the credits the open took (0 on a re-open); null outside the rules.
  final int? creditsCharged;

  /// #2750 — the refusal's own counts (null on every other outcome).
  final int? creditsNeeded;
  final int? creditsAvailable;

  /// #2750 part D — 'week' / 'day' when an opening limit refused it; null otherwise.
  final String? limit;
  final int? dailyLimit;

  bool get weekLimitReached => limit == 'week';
  bool get dailyLimitReached => limit == 'day';

  /// #2747 — null = open for good (no end date). Present on a grant from the live API.
  final String? openUntil;

  /// True only when the server granted a real unlock (carried an [unlockId]).
  bool get granted => available;

  /// True only for the honest "not enough credits" answer.
  bool get insufficient =>
      !available && creditsNeeded != null && creditsAvailable != null;

  @override
  List<Object?> get props => <Object?>[
        available,
        unlockId,
        expiresAt,
        creditsCharged,
        creditsNeeded,
        creditsAvailable,
        limit,
        dailyLimit,
        openUntil,
      ];
}

/// #2750 — the contact price for one page of cards (`POST /payer/unlocks/quotes`).
/// A worker absent from [creditsByWorker] has no quote; an API 404 means no rules
/// at all and the caller keeps today's button. Nothing here describes a worker.
class UnlockQuotes extends Equatable {
  const UnlockQuotes({
    required this.creditsByWorker,
    required this.creditsAvailable,
    this.waivedWorkers = const <String>{},
  });

  final Map<String, int> creditsByWorker;
  final int creditsAvailable;

  /// #2750 part C — workers whose open is free because RVM's placement team waived it.
  final Set<String> waivedWorkers;

  bool waivedFor(String workerId) => waivedWorkers.contains(workerId);

  /// The quoted credits for [workerId], or null when there is no quote for him.
  int? creditsFor(String workerId) => creditsByWorker[workerId];

  /// True only when a price and the spendable balance are known and the price is beyond it.
  bool unaffordableFor(String workerId) {
    final int? credits = creditsFor(workerId);
    return credits != null && credits > creditsAvailable;
  }

  /// Fold a grant / refusal into this page's quote without a second list read.
  UnlockQuotes afterUnlock(String workerId, UnlockResult result) {
    if (result.granted) {
      return UnlockQuotes(
        creditsByWorker: <String, int>{...creditsByWorker, workerId: 0},
        creditsAvailable: (creditsAvailable - (result.creditsCharged ?? 1))
            .clamp(0, creditsAvailable)
            .toInt(),
        waivedWorkers: waivedWorkers,
      );
    }
    if (result.insufficient) {
      return UnlockQuotes(
        creditsByWorker: creditsByWorker,
        creditsAvailable: result.creditsAvailable!,
        waivedWorkers: waivedWorkers,
      );
    }
    return this;
  }

  /// Null when the wire body is not the contract (a 2xx that is not a quote page).
  static UnlockQuotes? tryFromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final Object? rows = json['quotes'];
    final Object? available = json['credits_available'];
    if (rows is! List<dynamic> || available is! num || !available.isFinite) {
      return null;
    }
    final Map<String, int> byWorker = <String, int>{};
    final Set<String> waived = <String>{};
    for (final Object? row in rows) {
      if (row is! Map<String, dynamic>) return null;
      final Object? id = row['worker_id'];
      final Object? credits = row['credits'];
      if (id is! String ||
          id.isEmpty ||
          credits is! num ||
          !credits.isFinite ||
          credits < 0) {
        return null;
      }
      byWorker[id] = credits.toInt();
      if (row['waived'] == true) waived.add(id);
    }
    final int spendable = available.toInt();
    if (spendable < 0) return null;
    return UnlockQuotes(
      creditsByWorker: Map<String, int>.unmodifiable(byWorker),
      creditsAvailable: spendable,
      waivedWorkers: Set<String>.unmodifiable(waived),
    );
  }

  @override
  List<Object?> get props =>
      <Object?>[creditsByWorker, creditsAvailable, waivedWorkers];
}

/// One row of `GET /payer/unlocks` — the caller's OWN unlocks (#2033 payer
/// view). PII-free: opaque ids, the payer-visible [status] (`granted` |
/// `revealed` | `expired` | `revoked`; the server derives `expired` from
/// `expires_at` at read time) and the grant window. Never a name or phone.
///
/// Read so a card the payer ALREADY paid for opens on "View" instead of asking
/// for another credit. Display state only: the server stays the authority — a
/// re-unlock of a live grant returns that grant without a second debit (F-6).
class PayerUnlock extends Equatable {
  const PayerUnlock({
    required this.unlockId,
    required this.workerId,
    required this.status,
    this.expiresAt,
    this.openUntil,
  });

  final String unlockId;

  /// Null after a DSAR hard-delete SET NULL the column (migration 0030).
  final String? workerId;
  final String status;
  final String? expiresAt;

  /// #2747 — null = open for good (no "until" date); absent reads as [expiresAt].
  final String? openUntil;

  /// A grant this payer can still reveal: the server says `granted`/`revealed`
  /// AND its window has not lapsed by [now]. Both must agree, so a device clock
  /// running behind can never present a grant the server already expired. A null
  /// [openUntil] is open for good.
  bool isLiveAt(DateTime now) {
    if (status != 'granted' && status != 'revealed') return false;
    final DateTime? until =
        expiresAt == null ? null : DateTime.tryParse(expiresAt!);
    return until == null || until.isAfter(now);
  }

  /// Null for a row without an unlock id — nothing could reveal it.
  static PayerUnlock? tryFromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final Object? id = json['unlock_id'];
    if (id is! String || id.isEmpty) return null;
    final Object? worker = json['worker_id'];
    final Object? status = json['status'];
    final Object? expires = json['expires_at'];
    return PayerUnlock(
      unlockId: id,
      workerId: worker is String && worker.isNotEmpty ? worker : null,
      status: status is String ? status : '',
      expiresAt: expires is String && expires.isNotEmpty ? expires : null,
      // A KEY present with null means open for good; an ABSENT key is an older server, where the
      // stored window's end is the answer.
      openUntil: json.containsKey('open_until')
          ? (json['open_until'] is String &&
                  (json['open_until'] as String).isNotEmpty
              ? json['open_until'] as String
              : null)
          : (expires is String && expires.isNotEmpty ? expires : null),
    );
  }

  @override
  List<Object?> get props =>
      <Object?>[unlockId, workerId, status, expiresAt, openUntil];
}

/// #2747 — what `GET /payer/unlocks/:unlockId/contact` says. The success carries the name and
/// number for display ONLY: never cached, stored or logged. The neutral deny gives no reason; an
/// `off` (404) means the rule is off for the company, so today's opened screen stays.
class ContactReadResult extends Equatable {
  const ContactReadResult.contact({
    required this.fullName,
    required this.phone,
    this.openedAt,
  })  : status = ContactReadStatus.contact,
        available = true;

  const ContactReadResult.unavailable()
      : status = ContactReadStatus.unavailable,
        available = false,
        fullName = null,
        phone = null,
        openedAt = null;

  const ContactReadResult.off()
      : status = ContactReadStatus.off,
        available = false,
        fullName = null,
        phone = null,
        openedAt = null;

  final ContactReadStatus status;
  final bool available;
  final String? fullName;
  final String? phone;
  final String? openedAt;

  @override
  List<Object?> get props =>
      <Object?>[status, available, fullName, phone, openedAt];
}

enum ContactReadStatus { contact, unavailable, off }

/// Result of `POST /payer/unlocks/:unlockId/reveal`. Success carries a
/// [relayHandle] (an in-app relay/proxy address — NEVER a raw phone) + [channel]
/// (`in_app_relay` | `proxy_number`). The neutral DENY is a typed variant.
class RevealResult extends Equatable {
  const RevealResult.relay({
    required this.relayHandle,
    required this.channel,
    this.expiresAt,
  }) : available = true;

  const RevealResult.unavailable()
      : available = false,
        relayHandle = null,
        channel = null,
        expiresAt = null;

  final bool available;
  final String? relayHandle;
  final String? channel;
  final String? expiresAt;

  bool get revealed => available;

  @override
  List<Object?> get props =>
      <Object?>[available, relayHandle, channel, expiresAt];
}

/// Result of `POST /payer/resume-disclosures`. Success carries a signed
/// [resumeUrl] to a MASKED résumé PDF (PII redacted server-side). The neutral
/// DENY is a typed variant.
///
/// #3119 item 5 — on a Campus-only job the success is the student's OWN résumé
/// instead: [source] is `campus_own` and [contentType] names the uploaded file
/// (a PDF or a Word type). It is opened or downloaded, never rendered as a
/// masked PDF. When Campus has no link to give, the answer is
/// [DisclosureResult.notAvailable] with a [retryable] flag.
class DisclosureResult extends Equatable {
  const DisclosureResult.disclosed({
    required this.disclosureId,
    required this.resumeUrl,
    this.expiresAt,
    this.source,
    this.contentType,
  })  : available = true,
        notAvailable = false,
        retryable = false;

  const DisclosureResult.unavailable()
      : available = false,
        notAvailable = false,
        retryable = false,
        disclosureId = null,
        resumeUrl = null,
        expiresAt = null,
        source = null,
        contentType = null;

  /// #3119 item 5 — the student applied on Campus but there is no résumé link
  /// to give. [retryable] is true only when Campus could not be reached.
  const DisclosureResult.notAvailable({required this.retryable})
      : available = false,
        notAvailable = true,
        disclosureId = null,
        resumeUrl = null,
        expiresAt = null,
        source = 'campus_own',
        contentType = null;

  final bool available;
  final String? disclosureId;
  final String? resumeUrl;
  final String? expiresAt;

  /// #3119 item 5 — `campus_own` when this is the student's own Campus file.
  final String? source;

  /// #3119 item 5 — the uploaded file type Campus named (PDF or Word).
  final String? contentType;

  /// #3119 item 5 — Campus gave no link; see [DisclosureResult.notAvailable].
  final bool notAvailable;

  /// #3119 item 5 — Campus could not be reached (only meaningful with
  /// [notAvailable]).
  final bool retryable;

  bool get disclosed => available;

  /// #3119 item 5 — the student's own Campus upload, not a masked BadaBhai PDF.
  bool get isCampusOwn => source == 'campus_own';

  @override
  List<Object?> get props => <Object?>[
        available,
        disclosureId,
        resumeUrl,
        expiresAt,
        source,
        contentType,
        notAvailable,
        retryable,
      ];
}

/// One row of `GET /payer/resume-disclosures` — the caller's OWN masked-resume
/// disclosure history (newest-first, ≤500). PII-FREE: opaque worker/posting ids
/// + a masked resume ref + timestamps, NEVER a name or phone. The `payer_id` on
/// the wire is always the caller's own id, so it is not surfaced here.
class PayerDisclosure extends Equatable {
  const PayerDisclosure({
    required this.disclosureId,
    required this.workerId,
    required this.jobPostingId,
    required this.status,
    required this.resumeRef,
    required this.disclosedAt,
    required this.expiresAt,
    required this.createdAt,
  });

  final String disclosureId;

  /// Opaque worker UUID, or `null` after a DSAR worker hard-delete SET NULL the
  /// column (migration 0030). Mirrors the backend `worker_id: string | null`.
  final String? workerId;
  final String? jobPostingId;
  final String status;
  final String? resumeRef;
  final String? disclosedAt;
  final String? expiresAt;
  final String createdAt;

  factory PayerDisclosure.fromJson(Map<String, dynamic> json) =>
      PayerDisclosure(
        disclosureId: json['disclosure_id'] as String? ?? '',
        workerId: json['worker_id'] as String?,
        jobPostingId: json['job_posting_id'] as String?,
        status: json['status'] as String? ?? '',
        resumeRef: json['resume_ref'] as String?,
        disclosedAt: json['disclosed_at'] as String?,
        expiresAt: json['expires_at'] as String?,
        createdAt: json['created_at'] as String? ?? '',
      );

  @override
  List<Object?> get props => <Object?>[
        disclosureId,
        workerId,
        jobPostingId,
        status,
        resumeRef,
        disclosedAt,
        expiresAt,
        createdAt,
      ];
}

/// A non-2xx from a WRITE endpoint the caller must handle honestly rather than
/// blindly retry — e.g. a 409 illegal lifecycle transition (already closed /
/// no active plan / active boost exists), a 400 no-op update, or a 404 unknown
/// pack. Carries only the HTTP status + an optional server error [code]; NEVER a
/// message with PII. Money DENY (HTTP 200 `{status:"unavailable"}`) is NOT this
/// — that is a typed unavailable result, not an exception.
class PayerApiException implements Exception {
  const PayerApiException(
    this.statusCode, {
    this.code,
    this.reason,
    this.companyStatus,
    this.validationMessage,
    this.fieldErrors = const <String, String>{},
  });

  final int statusCode;

  /// Optional opaque server error code (never PII).
  final String? code;

  /// #3290 — the server's machine-readable `error.reason` when it names one
  /// (`company_not_approved` on a refused publish / resume / agency create).
  final String? reason;

  /// #3290 — with [isCompanyNotApproved], the company's approval state
  /// (`pending` | `rejected` | `suspended`).
  final String? companyStatus;

  /// The server's first FIELD-level validation message, already made
  /// human-readable (e.g. `Job title: Must not contain a company name.`).
  /// Null when the failure is not a per-field validation issue. The server
  /// names the field, never the offending value, so this is safe to render.
  final String? validationMessage;

  /// #2595 — EVERY field-level issue of a validation 400, keyed by the wire
  /// field at the head of its path (`role_title`, `description`, `benefits`
  /// for `benefits.2`), first issue per field winning. Each message is
  /// phrased to sit AT that field, so it carries no field label
  /// (`Must not contain links.`). Empty when the 400 names no field. Same
  /// safety as [validationMessage]: field and reason only, never the value.
  final Map<String, String> fieldErrors;

  bool get isConflict => statusCode == 409;
  bool get isBadRequest => statusCode == 400;
  bool get isNotFound => statusCode == 404;

  /// #1652 — a job edit that both SET and CLEARED one field (see
  /// [kJobEditSetAndClearedCode]).
  bool get isSetAndCleared => code == kJobEditSetAndClearedCode;

  /// #2635 — a company job write refused because the job would be live
  /// without one of the 16 trades (see [kPostingTradeRequiredCode]).
  bool get isPostingTradeRequired => code == kPostingTradeRequiredCode;

  /// #3290 — a publish / resume / agency create refused because the company is
  /// not yet approved by an admin (`pending`, `rejected` or `suspended`).
  bool get isCompanyNotApproved =>
      reason == kCompanyNotApprovedReason || code == kCompanyNotApprovedReason;

  /// #2746 — targeting sent with an audience that has no RVM part.
  bool get isTargetingNeedsRvmAudience =>
      code == kTargetingNeedsRvmAudienceCode;

  /// #2746 — a branch/course id is not an active option.
  bool get isTargetingOptionNotOffered =>
      code == kTargetingOptionNotOfferedCode;

  @override
  String toString() =>
      'PayerApiException($statusCode${code == null ? '' : ', $code'})';
}

/// #2193 — the [PayerApiException.code] for an invite the server refuses because
/// of the ACCOUNT, not the link (ADR-0053 §3.5: already in a team, anchors a
/// team, or a vertical-role mismatch).
///
/// The server sends a neutral 409 with no reason code ON PURPOSE — the caller
/// must not learn WHICH invariant failed. The HTTP client stamps this code from
/// the message so the UI can say "this account", instead of sending the payer
/// back to the inviter for a fresh link that would fail identically forever.
const String kOrgInviteNotAcceptableCode = 'org_invite_not_acceptable';

/// #1652 — the [PayerApiException.code] for a job edit whose body both SETS and
/// CLEARS the same field, which both edit PATCHes reject with a 400.
///
/// The server sends no code of its own: its 400 is a validation failure whose
/// issue path is `clear`, and the HTTP client stamps this code on it. The HTTP
/// client and the mock also refuse the same contradiction BEFORE sending, with
/// the same code, so the request that cannot succeed never leaves the device. A
/// closed token — never PII, never rendered.
const String kJobEditSetAndClearedCode = 'JOB_EDIT_SET_AND_CLEARED';

/// What the payer is told when a job edit comes back [kJobEditSetAndClearedCode]
/// — the real reason (nothing was saved, and why), not a generic retry.
const String kJobEditSetAndClearedMessage =
    'Nothing was saved — one detail was both changed and removed in the same '
    'save. Open the job again and retry.';

/// The [PayerApiException.code] for a job-edit PATCH the server refused because
/// nothing supplied differed from the stored row (`400 no effective changes to
/// apply`). Not a closed job and not a validation failure — the save was a
/// no-op. The HTTP client stamps this from the server's message so the UI can
/// say "nothing changed" instead of the old blanket "already closed" claim.
const String kJobEditNoChangesCode = 'JOB_EDIT_NO_CHANGES';

/// The [PayerApiException.code] for a job-edit PATCH rejected because the row
/// is `closed` (`400 Job is closed and cannot be edited`) — closed is terminal.
const String kJobEditClosedCode = 'JOB_EDIT_CLOSED';

/// What the payer is told on [kJobEditNoChangesCode]: the save was a no-op.
const String kJobEditNoChangesMessage =
    'Nothing to save — change a field first.';

/// What the payer is told on [kJobEditClosedCode]: closed is terminal.
const String kJobEditClosedMessage = 'This job is closed and cannot be edited.';

/// #2635 — the [PayerApiException.code] for a company job write the server
/// refused because it would leave a LIVE job outside the 16 postable trades:
/// publishing one that names none of them, or moving an open/paused one off
/// them. Matching runs only for those trades, so such a job would reach nobody.
///
/// It is the server's own machine-readable `error.reason`, verbatim — unlike
/// the codes above, the HTTP client reads it rather than inferring it from a
/// message. Never rendered: the payer sees [kPostingTradeRequiredMessage].
const String kPostingTradeRequiredCode = 'posting_trade_required';

/// What the payer is told on [kPostingTradeRequiredCode] — AT the trade
/// picker, never in place of it, and never the server's own message. Also the
/// forms' own refusal when a company job has no trade picked yet, so one rule
/// reads one way wherever it is met.
const String kPostingTradeRequiredMessage = 'Pick a trade';

/// #3290 — the server's `error.reason` on a publish / resume / agency create
/// refused because the company is not approved by an admin yet.
const String kCompanyNotApprovedReason = 'company_not_approved';

/// #3290 — the clear copy for a company approval refusal, by its status.
const String kCompanyApprovalPendingMessage =
    'Your company is waiting for admin approval. You can save drafts, but you cannot publish yet.';
const String kCompanyApprovalRejectedMessage =
    "Your company's approval was rejected, so you cannot publish. You can still sign in and save drafts; your open jobs are hidden until an admin approves the company again.";
const String kCompanyApprovalSuspendedMessage =
    "Your company's approval is suspended, so you cannot publish. You can still sign in and save drafts; your open jobs are hidden until an admin approves the company again.";

String companyApprovalBlockedMessage(String? status) => switch (status) {
      'rejected' => kCompanyApprovalRejectedMessage,
      'suspended' => kCompanyApprovalSuspendedMessage,
      _ => kCompanyApprovalPendingMessage,
    };

/// #2746 — the server's `error.reason` when targeting is sent with an audience
/// that has no RVM part.
const String kTargetingNeedsRvmAudienceCode = 'targeting_needs_rvm_audience';

/// What the payer is told on [kTargetingNeedsRvmAudienceCode].
const String kTargetingNeedsRvmAudienceMessage =
    'Choose RVM students (or both) before picking branches or courses.';

/// #2746 — the server's `error.reason` when a branch/course id is not an active
/// option of its kind.
const String kTargetingOptionNotOfferedCode = 'targeting_option_not_offered';

/// What the payer is told on [kTargetingOptionNotOfferedCode].
const String kTargetingOptionNotOfferedMessage =
    'One of the selected branches or courses is no longer offered. Remove it and save again.';

// --- Agency demand (ADR-0022) — jobs + referral funnel --------------------
// The agency (role='agent') owns its OWN faceless `jobs` rows: a coarse
// trade/title/city/pay/experience posting with NO employer name or worker
// identity by construction. `snake_case` IN (create/update body), `camelCase`
// OUT (the [AgencyJobView] projection). Status is `open | paused | closed`
// (#1202): a pause is REVERSIBLE (`open -> paused -> open`); only a close is
// terminal.

/// The ratified manufacturing alpha trade keys the agency create/edit route
/// accepts (`trade_key` enum — the same set the Reach core + resume content
/// recognize). Ordered for the Post-a-job select; never free text (a job can
/// never smuggle PII through an arbitrary string).
const List<String> kAgencyTradeKeys = <String>[
  'cnc_operator',
  'vmc_operator',
  'cnc_vmc_setter',
  'cnc_programmer',
  'vmc_programmer',
  'cad_designer',
  'solidworks_designer',
  'autocad_draftsman',
  'quality_inspector',
  'production_engineer',
  'maintenance_technician',
  'tool_room_technician',
  'machine_operator',
  'assembly_technician',
  'fitter',
];

/// Human labels for the [kAgencyTradeKeys] enum (display only — the wire always
/// carries the key).
const Map<String, String> kAgencyTradeLabels = <String, String>{
  'cnc_operator': 'CNC Operator',
  'vmc_operator': 'VMC Operator',
  'cnc_vmc_setter': 'CNC / VMC Setter',
  'cnc_programmer': 'CNC Programmer',
  'vmc_programmer': 'VMC Programmer',
  'cad_designer': 'CAD Designer',
  'solidworks_designer': 'SolidWorks Designer',
  'autocad_draftsman': 'AutoCAD Draftsman',
  'quality_inspector': 'Quality Inspector',
  'production_engineer': 'Production Engineer',
  'maintenance_technician': 'Maintenance Technician',
  'tool_room_technician': 'Tool Room Technician',
  'machine_operator': 'Machine Operator',
  'assembly_technician': 'Assembly Technician',
  'fitter': 'Fitter',
};

/// Label for a trade key — falls back to the raw key for an unknown value.
String agencyTradeLabel(String key) => kAgencyTradeLabels[key] ?? key;

/// The 63 declared job ROLE kinds (`role_kind`, migration 0131 + #2999) — DISPLAY /
/// CLASSIFICATION ONLY, never a match input. This is the value that picks the
/// role illustration on the worker's job card; a posting without it still
/// renders the generic art. Mirrors `TRADE_FORM_KINDS_ALL` in
/// `@badabhai/types` (the backend's closed enum), so the payer app asks for the
/// same field payer-web already sends.
const List<String> kJobRoleKinds = <String>[
  'cnc_turner',
  'vmc_milling',
  'cnc_grinding',
  'conventional_machinist',
  'tool_die_maker',
  'cam_programmer',
  'cad_draughtsman',
  'welder',
  'sheet_metal_worker',
  'press_operator',
  'painter_coating',
  'fitter',
  'maintenance_technician',
  'industrial_electrician',
  'assembly_line_worker',
  'quality_inspector',
  'injection_moulding_operator',
  'mould_die_maker',
  'blow_moulding_operator',
  'rubber_moulding_operator',
  'plastic_process_technician',
  'cad_designer_3d',
  'plc_automation_technician',
  'edm_wirecut_operator',
  'heat_treatment_technician',
  'production_supervisor',
  'foundry_forging_operator',
  // CEO pack v2 — the 36 declared trades of the 60-trade catalogue (#2999).
  'gear_cutting_operator',
  'boring_machine_operator',
  'spm_finishing_operator',
  'cnc_router_operator',
  'fabricator',
  'tube_bending_operator',
  'foundry_operator',
  'die_casting_operator',
  'forging_operator',
  'plating_operator',
  'plastic_extrusion_operator',
  'cmm_operator',
  'ndt_technician',
  'calibration_technician',
  'material_lab_technician',
  'quality_engineer',
  'robot_operator_programmer',
  'instrumentation_technician',
  'hvac_rac_technician',
  'utility_operator',
  'maintenance_engineer',
  'service_engineer',
  'production_engineer',
  'process_engineer',
  'npd_engineer',
  'safety_officer',
  'project_site_engineer',
  'technical_sales_engineer',
  'ppc_engineer',
  'store_keeper',
  'purchase_engineer',
  'dispatch_logistics_executive',
  'forklift_operator',
  'crane_operator',
  'cae_analyst',
  'piping_designer',
];

/// Human labels for [kJobRoleKinds] (display only — the wire always carries the
/// key). Mirrors `JOB_ROLE_LABELS` in `@badabhai/types`.
const Map<String, String> kJobRoleLabels = <String, String>{
  'cnc_turner': 'CNC Turner',
  'vmc_milling': 'CNC Machining Centre Operator',
  'cnc_grinding': 'CNC Grinding Operator',
  'conventional_machinist': 'Conventional Machinist',
  'tool_die_maker': 'Tool & Die Maker',
  'cam_programmer': 'CAM Programmer',
  'cad_draughtsman': 'CAD Designer / Draughtsman',
  'welder': 'Welder',
  'sheet_metal_worker': 'Sheet Metal Worker',
  'press_operator': 'Press-shop Operator',
  'painter_coating': 'Painter / Powder Coating / Plating',
  'fitter': 'Fitter',
  'maintenance_technician': 'Maintenance Technician',
  'industrial_electrician': 'Industrial Electrician',
  'assembly_line_worker': 'Assembly Technician',
  'quality_inspector': 'Quality Inspector / QC',
  'injection_moulding_operator': 'Injection Moulding Operator',
  'mould_die_maker': 'Mould / Die Maker (Plastics)',
  'blow_moulding_operator': 'Blow Moulding Operator',
  'rubber_moulding_operator': 'Rubber Moulding Operator',
  'plastic_process_technician': 'Plastic Process / Quality Technician',
  'cad_designer_3d': '3D CAD Designer',
  'plc_automation_technician': 'PLC / Automation Technician',
  'edm_wirecut_operator': 'EDM / Wire-cut Operator',
  'heat_treatment_technician': 'Heat-Treatment Technician',
  'production_supervisor': 'Production Supervisor',
  'foundry_forging_operator': 'Foundry / Forging Operator',
  // CEO pack v2 (#2999).
  'gear_cutting_operator': 'Gear Cutting Operator',
  'boring_machine_operator': 'Boring Machine Operator (HBM)',
  'spm_finishing_operator': 'Honing / Broaching / SPM Operator',
  'cnc_router_operator': 'CNC Router / Engraving Operator (ArtCAM)',
  'fabricator': 'Fabricator / Structural Fitter',
  'tube_bending_operator': 'Tube Bending / Roll Forming Operator',
  'foundry_operator': 'Foundry / Casting Operator',
  'die_casting_operator': 'Die Casting Operator (PDC / GDC)',
  'forging_operator': 'Forging Operator',
  'plating_operator': 'Plating / Surface Treatment Operator',
  'plastic_extrusion_operator': 'Plastic Extrusion Operator',
  'cmm_operator': 'CMM Operator / Programmer',
  'ndt_technician': 'NDT Technician',
  'calibration_technician': 'Calibration / Metrology Lab Technician',
  'material_lab_technician': 'Material Testing / Met Lab Technician',
  'quality_engineer': 'Quality Engineer (QA / QC / SQA)',
  'robot_operator_programmer': 'Robot Operator / Programmer',
  'instrumentation_technician': 'Instrumentation Technician',
  'hvac_rac_technician': 'Refrigeration & AC (HVAC) Technician',
  'utility_operator': 'Utility Operator (Boiler / Compressor / DG / ETP)',
  'maintenance_engineer': 'Maintenance Engineer',
  'service_engineer': 'Service Engineer (Field / Machine Service)',
  'production_engineer': 'Production Engineer',
  'process_engineer': 'Process / Manufacturing Engineer',
  'npd_engineer': 'NPD / Development Engineer',
  'safety_officer': 'Safety / EHS Officer',
  'project_site_engineer': 'Project / Site Engineer (Mechanical)',
  'technical_sales_engineer': 'Technical Sales / Application Engineer',
  'ppc_engineer': 'PPC / Production Planning Engineer',
  'store_keeper': 'Store Keeper / Stores Executive',
  'purchase_engineer': 'Purchase / Vendor Development Engineer',
  'dispatch_logistics_executive': 'Dispatch / Logistics Executive',
  'forklift_operator': 'Forklift / Reach Truck Operator',
  'crane_operator': 'EOT Crane Operator / Rigger',
  'cae_analyst': 'CAE / FEA Analyst',
  'piping_designer': 'Piping Designer / Draughtsman',
};

/// Label for a role kind — null when the value is not one of the 27.
String? jobRoleLabel(String? kind) =>
    kind == null ? null : kJobRoleLabels[kind];

/// The label shown for a role kind — the server's catalogue label first, then
/// the built-in 27 labels, then a readable title-cased kind. Never empty for a
/// non-empty kind, so an installed copy that meets a new trade still shows a
/// name instead of a blank line.
String postingTradeLabelFor(
  String? roleKind, {
  Iterable<PostingTradeCatalogueRow> catalogue =
      const <PostingTradeCatalogueRow>[],
}) {
  final String kind = roleKind?.trim() ?? '';
  if (kind.isEmpty) return '';
  for (final PostingTradeCatalogueRow row in catalogue) {
    if (row.roleKind == kind && row.roleLabel.isNotEmpty) return row.roleLabel;
  }
  final String? known = kJobRoleLabels[kind];
  if (known != null && known.isNotEmpty) return known;
  return _titleCaseKind(kind);
}

String _titleCaseKind(String kind) => kind
    .split('_')
    .where((String word) => word.isNotEmpty)
    .map((String word) => '${word[0].toUpperCase()}${word.substring(1)}')
    .join(' ');

/// The coarse `needed_by` timing enum the agency route accepts.
const List<String> kAgencyNeededBy = <String>['immediate', 'soon', 'flexible'];

/// Label for a `needed_by` value.
String agencyNeededByLabel(String? value) => switch (value) {
      'immediate' => 'Immediate',
      'soon' => 'Soon',
      'flexible' => 'Flexible',
      _ => '—',
    };

/// WHAT THE PAY BAND MEANS (`pay_type`, #1648) — the closed enum BOTH demand
/// routes accept (`payTypeSchema`: company `job_postings` and agency `jobs`).
///
/// There is NO default here either: a posting that omits it stores NULL and the
/// worker's card shows the band with no pay-type pill. "Kitna haath me aayega"
/// is the worker's first question and a guessed answer is worse than none, so
/// the app never fills one in.
const List<String> kJobPayTypes = <String>['in_hand', 'gross', 'ctc'];

/// Display label for a `pay_type` — the raw enum is NEVER rendered. Null (not
/// stated) is the caller's to word: an edit form and a read-only card mean
/// different things by it, so this returns null and each surface says its own.
String? jobPayTypeLabel(String? value) => switch (value) {
      'in_hand' => 'In-hand',
      'gross' => 'Gross',
      'ctc' => 'CTC',
      _ => null,
    };

/// Compact whole-rupee formatter (western thousands grouping — wages sit well
/// under a lakh so this matches Indian grouping for the band). "₹22,000".
String _formatInr(int value) {
  final String digits = value.abs().toString();
  final StringBuffer out = StringBuffer();
  for (int i = 0; i < digits.length; i++) {
    if (i != 0 && (digits.length - i) % 3 == 0) out.write(',');
    out.write(digits[i]);
  }
  return '₹$out';
}

/// One agency-owned job posting (`GET /payer/agency/jobs` rows +
/// `POST/PATCH/close/pause/resume` results). PII-free by construction: a coarse
/// trade key, generic title, city/area label, integer ₹ pay band, year counts,
/// and a coarse timing enum — NEVER an employer name or worker identity.
/// [status] is `open | paused | closed` (#1202): a pause is REVERSIBLE
/// (`open -> paused -> open` via resume); only a close is terminal.
class AgencyJobView extends Equatable {
  const AgencyJobView({
    required this.id,
    required this.status,
    required this.tradeKey,
    required this.title,
    required this.city,
    required this.applicantsReceived,
    this.area,
    this.payMin,
    this.payMax,
    this.payType,
    this.minExperienceYears,
    this.maxExperienceYears,
    this.neededBy,
    this.description,
    this.shift,
    this.benefits,
    this.requirements,
    this.roleKind,
    this.matchSkillIds = const <String>[],
    this.tradeLevel,
    this.tradeAnswers,
    this.createdAt,
    this.updatedAt,
  });

  /// One camelCase wire row → [AgencyJobView] (create/list/get/patch/lifecycle
  /// all share this shape).
  factory AgencyJobView.fromJson(Map<String, dynamic> row) => AgencyJobView(
        id: row['id'] as String? ?? '',
        status: row['status'] as String? ?? 'open',
        tradeKey: row['tradeKey'] as String? ?? '',
        title: row['title'] as String? ?? '',
        city: row['city'] as String? ?? '',
        area: row['area'] as String?,
        payMin: (row['payMin'] as num?)?.toInt(),
        payMax: (row['payMax'] as num?)?.toInt(),
        payType: row['payType'] as String?,
        minExperienceYears: (row['minExperienceYears'] as num?)?.toInt(),
        maxExperienceYears: (row['maxExperienceYears'] as num?)?.toInt(),
        neededBy: row['neededBy'] as String?,
        // Migration 0131 — the display role. The agency view returns it as
        // `roleKind`; tolerate `role_kind` too for an older wire shape.
        roleKind: row['roleKind'] as String? ?? row['role_kind'] as String?,
        // #1647 — the write-only four, now readable. An ABSENT key stays null
        // (an older deployment simply does not return them); only a real `[]`
        // becomes an empty list, so "unstated" and "cleared" stay distinct.
        description: row['description'] as String?,
        shift: row['shift'] as String?,
        benefits: _optionalStringList(row['benefits']),
        requirements: _optionalStringList(row['requirements']),
        // ADR-0050 — the closed-set demand skills (`match_skill_ids`), returned
        // as an array once the API serves it; absent stays `[]` (no skills).
        matchSkillIds:
            _optionalStringList(row['match_skill_ids']) ?? const <String>[],
        tradeLevel: row['tradeLevel'] as String?,
        tradeAnswers: _optionalStringMapList(row['tradeAnswers']),
        applicantsReceived: (row['applicantsReceived'] as num?)?.toInt() ?? 0,
        createdAt: row['createdAt'] as String?,
        updatedAt: row['updatedAt'] as String?,
      );

  /// Opaque job UUID.
  final String id;

  /// `open` | `paused` | `closed` (#1202). A pause is reversible via resume;
  /// only a close is terminal.
  final String status;
  final String tradeKey;
  final String title;
  final String city;
  final String? area;
  final int? payMin;
  final int? payMax;

  /// What the ₹ band means — `in_hand | gross | ctc`, or null when unstated
  /// (#1648). Never defaulted; see [kJobPayTypes].
  final String? payType;
  final int? minExperienceYears;
  final int? maxExperienceYears;
  final String? neededBy;

  /// The declared role kind (`role_kind`, one of [kJobRoleKinds]) — display /
  /// classification only. It picks the role illustration on the worker's card;
  /// null renders the generic art.
  final String? roleKind;

  // --- The WORKER-VISIBLE content the job card renders VERBATIM -------------
  // `AgencyService.toJobView` returns all four since #1647, so the edit form
  // PREFILLS them instead of telling the payer their typing overwrites a value
  // it could not show. NULL vs EMPTY is preserved on the two lists: null =
  // nothing stated, `[]` = an empty list was stored.
  final String? description;
  final String? shift;
  final List<String>? benefits;
  final List<String>? requirements;

  /// The closed-set demand skills this agency job asks for (`match_skill_ids`,
  /// ADR-0050). Empty when none picked / the API does not serve it yet.
  final List<String> matchSkillIds;

  /// Migration 0141 — the display-only rung and the poster's chip answers.
  final String? tradeLevel;
  final Map<String, List<String>>? tradeAnswers;
  final int applicantsReceived;
  final String? createdAt;
  final String? updatedAt;

  bool get isOpen => status == 'open';
  bool get isPaused => status == 'paused';
  bool get isClosed => status == 'closed';

  /// Display label for the trade key (never the raw key on-screen).
  String get tradeLabel => agencyTradeLabel(tradeKey);

  /// "Pune · Chakan" | "Pune" — the coarse location line.
  String get locationText =>
      area == null || area!.isEmpty ? city : '$city · $area';

  /// "₹22,000–₹28,000" | "₹22,000+" | "up to ₹28,000" | null (no band set).
  String? get payRangeLabel {
    final int? lo = payMin;
    final int? hi = payMax;
    if (lo == null && hi == null) return null;
    if (lo != null && hi != null) return '${_formatInr(lo)}–${_formatInr(hi)}';
    if (lo != null) return '${_formatInr(lo)}+';
    return 'up to ${_formatInr(hi!)}';
  }

  /// "2–6 yrs" | "2+ yrs" | "up to 6 yrs" | null (no band set).
  String? get experienceLabel {
    final int? lo = minExperienceYears;
    final int? hi = maxExperienceYears;
    if (lo == null && hi == null) return null;
    if (lo != null && hi != null) return '$lo–$hi yrs';
    if (lo != null) return '$lo+ yrs';
    return 'up to $hi yrs';
  }

  @override
  List<Object?> get props => <Object?>[
        id,
        status,
        tradeKey,
        title,
        city,
        area,
        payMin,
        payMax,
        payType,
        minExperienceYears,
        maxExperienceYears,
        neededBy,
        description,
        shift,
        benefits,
        requirements,
        roleKind,
        matchSkillIds,
        tradeLevel,
        tradeAnswers,
        applicantsReceived,
        createdAt,
        updatedAt,
      ];
}

/// The AGENCY job fields `PATCH /payer/agency/jobs/:id` may UNSET through its
/// `clear` list (#1652) — the server's `CLEARABLE_AGENCY_JOB_FIELDS`.
///
/// SHORTER than [JobPostingClearField] on purpose: `jobs.trade_key`,
/// `jobs.title` and `jobs.city` are NOT NULL, so the agency route has no name
/// for them (while a company posting's city IS clearable — same word, different
/// table). [wire] is the exact name the route accepts AND the body key it must
/// never share a request with (set + clear of one field is a 400).
enum AgencyJobClearField {
  area('area'),
  payMin('pay_min'),
  payMax('pay_max'),
  payType('pay_type'),
  minExperienceYears('min_experience_years'),
  maxExperienceYears('max_experience_years'),
  neededBy('needed_by'),
  description('description'),
  shift('shift'),
  benefits('benefits'),
  requirements('requirements'),

  /// Migration 0131 (#1840) — `jobs.role_kind` is nullable, so it is clearable
  /// (unlike `trade_key`). Not surfaced by the app yet.
  roleKind('role_kind'),

  /// Migration 0141 - both nullable.
  tradeLevel('trade_level'),
  tradeAnswers('trade_answers');

  const AgencyJobClearField(this.wire);

  /// The field's name on the wire (`clear: [wire]`).
  final String wire;
}

/// A jsonb string array that may be ABSENT (null) or an EMPTY list, keeping the
/// two distinguishable — unlike the `[]`-defaulting parse used for the columns
/// (`match_skill_ids`) the server always returns as an array.
List<String>? _optionalStringList(Object? value) => value is List<dynamic>
    ? List<String>.unmodifiable(value.whereType<String>())
    : null;

/// A closed-slug answer map (`{question_key: [option_key, …]}`), or null.
Map<String, List<String>>? _optionalStringMapList(Object? value) {
  if (value is! Map) return null;
  final out = <String, List<String>>{};
  for (final entry in value.entries) {
    final key = entry.key;
    final list = entry.value;
    if (key is! String || list is! List) continue;
    out[key] = List<String>.unmodifiable(list.whereType<String>());
  }
  return Map<String, List<String>>.unmodifiable(out);
}

/// The agency referral FUNNEL summary (`GET /payer/agency/referrals/summary`).
/// AGGREGATE counts only — there are NO per-worker rows on this seam (faceless).
/// A k-anonymity floor ([minBucket], e.g. 5) is applied server-side: a count
/// below the floor is suppressed to 0, so a `0` may mean "below the floor",
/// not literally "none".
class ReferralsSummary extends Equatable {
  const ReferralsSummary({
    required this.created,
    required this.clicked,
    required this.accepted,
    required this.minBucket,
  });

  factory ReferralsSummary.fromJson(Map<String, dynamic> row) =>
      ReferralsSummary(
        created: (row['created'] as num?)?.toInt() ?? 0,
        clicked: (row['clicked'] as num?)?.toInt() ?? 0,
        accepted: (row['accepted'] as num?)?.toInt() ?? 0,
        minBucket: (row['minBucket'] as num?)?.toInt() ?? 0,
      );

  /// Invites created (introduced).
  final int created;

  /// Invite links clicked.
  final int clicked;

  /// Invites accepted (worker onboarded/attributed).
  final int accepted;

  /// The k-anon floor — counts below it are suppressed to 0.
  final int minBucket;

  @override
  List<Object?> get props => <Object?>[created, clicked, accepted, minBucket];
}

// --- Org / team members (ADR-0027) ----------------------------------------
// The signed-in payer's org/team. FACELESS: the ONLY identity ever carried is a
// server-MASKED email ([emailMasked], e.g. "r•••@acme.in") — a raw email never
// lives on this model. Owner-only actions (invite / remove) are gated on
// [OrgMemberView.isOwner] of the [isSelf] row. `snake_case` on the wire.

/// One org member (`GET /payer/org/members` rows + the invite/accept results).
/// PII-free by construction: opaque [memberId] + coarse role/status + a masked
/// email + when they were invited. [isSelf] marks the current session's row
/// (renders the "You" tag and drives the owner-only gate).
class OrgMemberView extends Equatable {
  const OrgMemberView({
    required this.memberId,
    required this.orgRole,
    required this.status,
    required this.emailMasked,
    this.invitedAt,
    this.isSelf = false,
  });

  /// One snake_case wire row → [OrgMemberView] (list/invite/accept share this).
  factory OrgMemberView.fromJson(Map<String, dynamic> row) => OrgMemberView(
        memberId: row['member_id'] as String? ?? '',
        orgRole: row['org_role'] as String? ?? 'recruiter',
        status: row['status'] as String? ?? 'active',
        emailMasked: row['email_masked'] as String? ?? '',
        invitedAt: row['invited_at'] as String?,
        isSelf: row['is_self'] as bool? ?? false,
      );

  /// Opaque member id — the id sent to `DELETE /payer/org/members/:id`.
  final String memberId;

  /// `owner` | `recruiter`. Only an `owner` session may invite/remove.
  final String orgRole;

  /// `active` | `invited` | `removed`.
  final String status;

  /// Server-MASKED email — the only identity ever shown ("r•••@acme.in").
  final String emailMasked;

  /// ISO timestamp of the invite (`null` when absent on the wire).
  final String? invitedAt;

  /// True for the current session's own row.
  final bool isSelf;

  bool get isOwner => orgRole == 'owner';
  bool get isActive => status == 'active';
  bool get isInvited => status == 'invited';

  /// Display label for the role chip.
  String get roleLabel => isOwner ? 'Owner' : 'Recruiter';

  /// Display label for the status chip.
  String get statusLabel => switch (status) {
        'active' => 'Active',
        'invited' => 'Invited',
        'removed' => 'Removed',
        _ => status,
      };

  @override
  List<Object?> get props =>
      <Object?>[memberId, orgRole, status, emailMasked, invitedAt, isSelf];
}

// --- Hiring capacity (ADR-0016) -------------------------------------------
// The payer's concurrent-active-vacancy allowance. PII-free: opaque payer_id +
// counts + a catalog tier code + a window timestamp only. `active_plan_count`
// is the DERIVED live count of the SESSION payer's active plans (headroom = the
// allowance minus what is in use).

/// The payer's OWN capacity read (`GET /payer/capacity`). [maxActiveVacancies]
/// is the ALLOWANCE and [activePlanCount] the amount USED; [sourceTier] +
/// [expiresAt] describe the tier that granted the current allowance (both
/// `null` on the base tier). PII-free.
class CapacityView extends Equatable {
  const CapacityView({
    required this.maxActiveVacancies,
    required this.activePlanCount,
    this.sourceTier,
    this.expiresAt,
  });

  factory CapacityView.fromJson(Map<String, dynamic> row) => CapacityView(
        maxActiveVacancies: (row['max_active_vacancies'] as num?)?.toInt() ?? 0,
        activePlanCount: (row['active_plan_count'] as num?)?.toInt() ?? 0,
        sourceTier: row['source_tier'] as String?,
        expiresAt: row['expires_at'] as String?,
      );

  final int maxActiveVacancies;
  final int activePlanCount;
  final String? sourceTier;
  final String? expiresAt;

  /// Headroom left in the allowance (never negative).
  int get remaining =>
      (maxActiveVacancies - activePlanCount).clamp(0, maxActiveVacancies);

  /// True once every allowed active vacancy is in use.
  bool get atCapacity =>
      maxActiveVacancies > 0 && activePlanCount >= maxActiveVacancies;

  /// 0..1 usage fraction for the meter (0 when no allowance).
  double get usage =>
      maxActiveVacancies == 0 ? 0 : activePlanCount / maxActiveVacancies;

  @override
  List<Object?> get props =>
      <Object?>[maxActiveVacancies, activePlanCount, sourceTier, expiresAt];
}

/// Display label for the capacity tier [code] the server reports as
/// `source_tier`. Display-only name for a code that came FROM the server — it
/// carries no price (the app has no capacity-purchase surface and must never
/// state a ₹ amount it cannot source). An unknown code renders as itself.
String capacityTierLabel(String? code) {
  if (code == null || code.isEmpty) return 'Base';
  return switch (code) {
    'cap_5' => '5 active vacancies',
    'cap_15' => '15 active vacancies',
    _ => code,
  };
}

// --- Match V1 · skill picker + reach preview -------------------------------
// The DEMAND-side skill taxonomy the payer picks from when posting, plus the
// deterministic reach preview that shows how many workers each picked skill (and
// its related skills) can reach. PII-free by construction: coarse skill ids +
// labels + integer counts only, NEVER a worker identity. `snake_case` on the
// wire, `camelCase` in Dart.

/// One selectable demand skill (`GET /payer/match/skills` rows). Carries the
/// skill's canonical [skillId] + display [label] + owning [industryId] and the
/// ids of RELATED skills the reach preview can widen into. Never free text — a
/// posting can only ever reference a known skill id.
class MatchSkill extends Equatable {
  const MatchSkill({
    required this.skillId,
    required this.label,
    required this.industryId,
    this.relatedSkillIds = const <String>[],
  });

  /// One wire row → [MatchSkill] (snake_case in, camelCase fallback for safety).
  factory MatchSkill.fromJson(Map<String, dynamic> row) => MatchSkill(
        skillId: (row['skill_id'] ?? row['skillId']) as String? ?? '',
        label: row['label'] as String? ?? '',
        industryId: (row['industry_id'] ?? row['industryId']) as String? ?? '',
        relatedSkillIds: ((row['related_skill_ids'] ?? row['relatedSkillIds'])
                    as List<dynamic>? ??
                const <dynamic>[])
            .whereType<String>()
            .toList(growable: false),
      );

  final String skillId;
  final String label;
  final String industryId;
  final List<String> relatedSkillIds;

  @override
  List<Object?> get props =>
      <Object?>[skillId, label, industryId, relatedSkillIds];
}

/// Migration 0141 — one chip on the role-specific posting form.
class PostingTradeOption extends Equatable {
  const PostingTradeOption({
    required this.optionKey,
    required this.value,
    required this.label,
    required this.match,
    this.matchSkillIds = const <String>[],
  });

  factory PostingTradeOption.fromJson(Map<String, dynamic> row) =>
      PostingTradeOption(
        optionKey: row['option_key'] as String? ?? '',
        value: row['value'] as String? ?? row['option_key'] as String? ?? '',
        label: row['label'] as String? ?? '',
        match: row['match'] as bool? ?? false,
        matchSkillIds:
            (row['match_skill_ids'] as List<dynamic>? ?? const <dynamic>[])
                .whereType<String>()
                .toList(growable: false),
      );

  final String optionKey;
  final String value;
  final String label;

  /// True when tapping this chip adds a match skill and changes reach.
  final bool match;
  final List<String> matchSkillIds;

  @override
  List<Object?> get props =>
      <Object?>[optionKey, value, label, match, matchSkillIds];
}

/// One question/chip group on the role-specific posting form.
class PostingTradeQuestion extends Equatable {
  const PostingTradeQuestion({
    required this.questionKey,
    required this.prompt,
    required this.answerType,
    this.options = const <PostingTradeOption>[],
  });

  factory PostingTradeQuestion.fromJson(Map<String, dynamic> row) =>
      PostingTradeQuestion(
        questionKey: row['question_key'] as String? ?? '',
        prompt: row['prompt'] as String? ?? '',
        answerType: row['answer_type'] as String? ?? 'multi_select',
        options: (row['options'] as List<dynamic>? ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(PostingTradeOption.fromJson)
            .toList(growable: false),
      );

  final String questionKey;
  final String prompt;

  /// `single_select` or `multi_select`.
  final String answerType;
  final List<PostingTradeOption> options;

  bool get singleSelect => answerType == 'single_select';

  @override
  List<Object?> get props =>
      <Object?>[questionKey, prompt, answerType, options];
}

/// One rung of the trade's display-only ladder.
class PostingTradeRung extends Equatable {
  const PostingTradeRung({
    required this.rung,
    required this.monthsFloor,
    required this.evidence,
    required this.confirmed,
    required this.priceTier,
  });

  factory PostingTradeRung.fromJson(Map<String, dynamic> row) =>
      PostingTradeRung(
        rung: row['rung'] as String? ?? '',
        monthsFloor: row['monthsFloor'] as String? ?? '',
        evidence: row['evidence'] as String? ?? '',
        confirmed: row['confirmed'] as bool? ?? false,
        priceTier: row['priceTier'] as String? ?? 'lower',
      );

  final String rung;
  final String monthsFloor;
  final String evidence;
  final bool confirmed;
  final String priceTier;

  @override
  List<Object?> get props =>
      <Object?>[rung, monthsFloor, evidence, confirmed, priceTier];
}

/// One row of `GET /payer/posting-trades/catalogue` — the trade picker's
/// server-ordered list. [roleKind] is the value a form is read for; all names
/// ([roleLabel], [departmentLabel]) are the server's own display strings.
class PostingTradeCatalogueRow extends Equatable {
  const PostingTradeCatalogueRow({
    required this.roleKind,
    required this.roleLabel,
    required this.department,
    required this.departmentLabel,
    required this.kind,
  });

  factory PostingTradeCatalogueRow.fromJson(Map<String, dynamic> row) =>
      PostingTradeCatalogueRow(
        roleKind: (row['role_kind'] ?? row['roleKind']) as String? ?? '',
        roleLabel: (row['role_label'] ?? row['roleLabel']) as String? ??
            (row['role_kind'] ?? row['roleKind']) as String? ??
            '',
        department:
            (row['department'] ?? row['department_key']) as String? ?? '',
        departmentLabel:
            (row['department_label'] ?? row['departmentLabel']) as String? ??
                '',
        kind: row['kind'] as String? ?? '',
      );

  final String roleKind;
  final String roleLabel;
  final String department;
  final String departmentLabel;

  /// `shop_floor` or `desk`.
  final String kind;

  bool get isDesk => kind == 'desk';

  @override
  List<Object?> get props =>
      <Object?>[roleKind, roleLabel, department, departmentLabel, kind];
}

/// The whole posting-side definition of one trade (`GET /payer/posting-trades`
/// or `GET /payer/posting-trades/:roleKind`).
class PostingTradeForm extends Equatable {
  const PostingTradeForm({
    required this.roleKind,
    required this.roleLabel,
    required this.packId,
    required this.matchSkillId,
    this.department = '',
    this.ladder = const <PostingTradeRung>[],
    this.questions = const <PostingTradeQuestion>[],
  });

  factory PostingTradeForm.fromJson(Map<String, dynamic> row) =>
      PostingTradeForm(
        roleKind: row['role_kind'] as String? ?? '',
        roleLabel:
            row['role_label'] as String? ?? row['role_kind'] as String? ?? '',
        packId: row['pack_id'] as String? ?? '',
        matchSkillId: row['match_skill_id'] as String? ?? '',
        department: row['department'] as String? ?? '',
        ladder: (row['ladder'] as List<dynamic>? ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(PostingTradeRung.fromJson)
            .toList(growable: false),
        questions: (row['questions'] as List<dynamic>? ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(PostingTradeQuestion.fromJson)
            .toList(growable: false),
      );

  final String roleKind;
  final String roleLabel;
  final String packId;
  final String matchSkillId;

  /// The department key added by `GET /payer/posting-trades/:roleKind`.
  final String department;
  final List<PostingTradeRung> ladder;
  final List<PostingTradeQuestion> questions;

  /// The base match skill plus every selected match chip, de-duplicated.
  List<String> matchSkillIdsFor(Map<String, List<String>> answers) {
    final out = <String>{matchSkillId};
    for (final question in questions) {
      final selected = answers[question.questionKey] ?? const <String>[];
      for (final option in question.options) {
        if (selected.contains(option.optionKey)) {
          out.addAll(option.matchSkillIds);
        }
      }
    }
    return out.toList(growable: false);
  }

  @override
  List<Object?> get props => <Object?>[
        roleKind,
        roleLabel,
        packId,
        matchSkillId,
        department,
        ladder,
        questions,
      ];
}

/// A related-skill preview under a picked [ReachSkill] (`related[]` rows of the
/// reach-preview response). [ticked] is the server's default include/exclude
/// state; the UI may untick it (sending the id in `unticked_related_ids`), which
/// removes its [reachCount] contribution on the next preview.
class RelatedPreview extends Equatable {
  const RelatedPreview({
    required this.skillId,
    required this.label,
    required this.ticked,
    required this.reachCount,
  });

  factory RelatedPreview.fromJson(Map<String, dynamic> row) => RelatedPreview(
        skillId: (row['skill_id'] ?? row['skillId']) as String? ?? '',
        label: row['label'] as String? ?? '',
        ticked: row['ticked'] as bool? ?? false,
        reachCount:
            ((row['reach_count'] ?? row['reachCount']) as num?)?.toInt() ?? 0,
      );

  final String skillId;
  final String label;
  final bool ticked;
  final int reachCount;

  @override
  List<Object?> get props => <Object?>[skillId, label, ticked, reachCount];
}

/// One picked skill's reach breakdown (`skills[]` rows of the reach-preview
/// response): the direct [reachCount] plus the [related] skills it can widen
/// into. Counts are how many workers the deterministic matcher would reach —
/// never a worker identity.
class ReachSkill extends Equatable {
  const ReachSkill({
    required this.skillId,
    required this.label,
    required this.reachCount,
    this.related = const <RelatedPreview>[],
  });

  factory ReachSkill.fromJson(Map<String, dynamic> row) => ReachSkill(
        skillId: (row['skill_id'] ?? row['skillId']) as String? ?? '',
        label: row['label'] as String? ?? '',
        reachCount:
            ((row['reach_count'] ?? row['reachCount']) as num?)?.toInt() ?? 0,
        related: ((row['related'] as List<dynamic>?) ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(RelatedPreview.fromJson)
            .toList(growable: false),
      );

  final String skillId;
  final String label;
  final int reachCount;
  final List<RelatedPreview> related;

  @override
  List<Object?> get props => <Object?>[skillId, label, reachCount, related];
}

/// The deterministic reach preview (`POST /payer/match/reach-preview`). Given
/// the picked [MatchSkill] ids (+ any unticked related ids), the matcher returns
/// per-skill breakdowns and the roll-up totals the post-a-job screen shows. All
/// counts are k-safe aggregates; [zeroReach] flags a picked set no worker meets
/// yet. PII-free.
class ReachPreview extends Equatable {
  const ReachPreview({
    this.skills = const <ReachSkill>[],
    this.reachSkillIds = const <String>[],
    this.reachTotal = 0,
    this.reachTier1 = 0,
    this.zeroReach = false,
    this.appliedUntickedIds = const <String>[],
    this.maxSkillsPerPosting = 0,
  });

  factory ReachPreview.fromJson(Map<String, dynamic> body) => ReachPreview(
        skills: ((body['skills'] as List<dynamic>?) ?? const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(ReachSkill.fromJson)
            .toList(growable: false),
        reachSkillIds: ((body['reach_skill_ids'] ?? body['reachSkillIds'])
                    as List<dynamic>? ??
                const <dynamic>[])
            .whereType<String>()
            .toList(growable: false),
        reachTotal:
            ((body['reach_total'] ?? body['reachTotal']) as num?)?.toInt() ?? 0,
        reachTier1:
            ((body['reach_tier1'] ?? body['reachTier1']) as num?)?.toInt() ?? 0,
        zeroReach: (body['zero_reach'] ?? body['zeroReach']) as bool? ?? false,
        appliedUntickedIds: ((body['applied_unticked_ids'] ??
                    body['appliedUntickedIds']) as List<dynamic>? ??
                const <dynamic>[])
            .whereType<String>()
            .toList(growable: false),
        maxSkillsPerPosting: ((body['max_skills_per_posting'] ??
                    body['maxSkillsPerPosting']) as num?)
                ?.toInt() ??
            0,
      );

  /// Per-picked-skill reach breakdowns (each with its related skills).
  final List<ReachSkill> skills;

  /// The skill ids that actually contribute reach (picked + still-ticked
  /// related), after applying [appliedUntickedIds].
  final List<String> reachSkillIds;

  /// Total distinct workers reachable across the picked set.
  final int reachTotal;

  /// Of [reachTotal], how many are tier-1 (direct) matches.
  final int reachTier1;

  /// True when the picked set reaches no worker yet (drives the empty/warn UX).
  final bool zeroReach;

  /// The related-skill ids the server applied as unticked in this preview.
  final List<String> appliedUntickedIds;

  /// The server-enforced cap on how many skills a single posting may carry.
  final int maxSkillsPerPosting;

  @override
  List<Object?> get props => <Object?>[
        skills,
        reachSkillIds,
        reachTotal,
        reachTier1,
        zeroReach,
        appliedUntickedIds,
        maxSkillsPerPosting,
      ];
}

// --- Agency · referred workers + batch invites -----------------------------
// AGENT-only supply surfaces. [AgencyWorker] is a FACELESS referral row (an
// opaque [ref] + coarse funnel counts, NEVER a name/phone); [MintedInvite] is a
// freshly minted invite code+link. Both are called only for an agency session —
// a company session's 403 surfaces as a typed [PayerApiException].

/// One referred worker in the agency's funnel (`GET /payer/agency/workers`).
/// PII-free: an opaque [ref] handle plus coarse progress/engagement counts and
/// a coarse last-active marker — never an identity. [lastActiveOn] is null when
/// the worker has not been active (or the marker is suppressed).
class AgencyWorker extends Equatable {
  const AgencyWorker({
    required this.ref,
    required this.profileComplete,
    required this.appliedCount,
    required this.unlockedCount,
    this.lastActiveOn,
  });

  /// One wire row → [AgencyWorker]. The route ships camelCase keys; snake_case
  /// is accepted as a defensive fallback.
  factory AgencyWorker.fromJson(Map<String, dynamic> row) => AgencyWorker(
        ref: row['ref'] as String? ?? '',
        profileComplete:
            (row['profileComplete'] ?? row['profile_complete']) as bool? ??
                false,
        appliedCount:
            ((row['appliedCount'] ?? row['applied_count']) as num?)?.toInt() ??
                0,
        unlockedCount: ((row['unlockedCount'] ?? row['unlocked_count']) as num?)
                ?.toInt() ??
            0,
        lastActiveOn: (row['lastActiveOn'] ?? row['last_active_on']) as String?,
      );

  /// Opaque worker referral handle — never a name/phone.
  final String ref;
  final bool profileComplete;
  final int appliedCount;
  final int unlockedCount;
  final String? lastActiveOn;

  @override
  List<Object?> get props => <Object?>[
        ref,
        profileComplete,
        appliedCount,
        unlockedCount,
        lastActiveOn
      ];
}

/// One freshly minted agency invite (`POST /payer/agency/invites/batch` rows).
/// Carries the opaque [agencyInviteId] plus the shareable [code] and [link]. A
/// batch mints [count] of these in one call.
class MintedInvite extends Equatable {
  const MintedInvite({
    required this.agencyInviteId,
    required this.code,
    required this.link,
  });

  factory MintedInvite.fromJson(Map<String, dynamic> row) => MintedInvite(
        agencyInviteId:
            (row['agency_invite_id'] ?? row['agencyInviteId']) as String? ?? '',
        code: row['code'] as String? ?? '',
        link: row['link'] as String? ?? '',
      );

  final String agencyInviteId;
  final String code;
  final String link;

  @override
  List<Object?> get props => <Object?>[agencyInviteId, code, link];
}

/// Result of publishing an AI job-posting chat draft
/// (`POST /payer/job-posting-chat/sessions/:id/publish`). Carries the created
/// [jobPostingId] the caller routes to, plus any [unmappedFields] the server
/// could not map from the conversational draft onto the structured posting
/// (empty when everything mapped cleanly) — surfaced so the UI can nudge the
/// payer to fill them on the posting afterwards.
class PublishJobResult extends Equatable {
  const PublishJobResult({
    required this.jobPostingId,
    this.unmappedFields = const <String>[],
    this.unsetCardFields = const <String>[],
  });

  final String jobPostingId;
  final List<String> unmappedFields;

  /// #1727 — the worker-card columns the created posting holds NULL.
  ///
  /// NOT the same report as [unmappedFields], and the two must never share a
  /// sentence: unmapped means "the interview collected this and the posting had
  /// nowhere to put it"; unset means "the column is empty". Publish deliberately
  /// never refuses a thin draft, so this is FACTS for the payer to act on, not a
  /// validation failure — and not every entry is a problem (a "5+ years" window
  /// legitimately has no max).
  final List<String> unsetCardFields;

  @override
  List<Object?> get props =>
      <Object?>[jobPostingId, unmappedFields, unsetCardFields];
}

/// Identity resolved at login for a chosen [PayerRole]. Kept here so the data
/// seam (not the UI) owns the canned identities, ready to be replaced by an
/// authenticated `/me` response.
PayerAccount accountFor(PayerRole role) => role.isAgency
    ? const PayerAccount(
        name: 'Apex Staffing',
        plan: 'Agency · supply + demand',
        initials: 'AS',
      )
    : const PayerAccount(
        name: 'Kalyani Industries',
        plan: 'Company account',
        initials: 'KI',
      );

/// The draft returned by `POST /payer/job-postings/description/draft` (#2719).
///
/// [description] is the trade/role-filtered English description, or null when
/// the server keeps the poster's own words (mock posture, deadline, blocked
/// input, an all-irrelevant transcript, or an unreachable ai-service). The draft
/// is NEVER stored by that call — the poster reviews it and the normal
/// create/edit path persists it.
class JobDescriptionDraft extends Equatable {
  const JobDescriptionDraft({required this.description, required this.isMock});

  factory JobDescriptionDraft.fromJson(Map<String, dynamic> json) =>
      JobDescriptionDraft(
        description: json['description'] as String?,
        isMock: json['is_mock'] as bool? ?? true,
      );

  final String? description;
  final bool isMock;

  @override
  List<Object?> get props => <Object?>[description, isMock];
}
