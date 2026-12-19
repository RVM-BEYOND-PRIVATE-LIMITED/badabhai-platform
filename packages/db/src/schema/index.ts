/**
 * BadaBhai Drizzle schema (Supabase Postgres).
 *
 * Conventions:
 * - All ids are uuid (gen_random_uuid()).
 * - All timestamps are `timestamptz`.
 * - Status-like columns are `text` with a TS `$type<...>()` for type-safety
 *   (kept as text rather than pg enums to keep migrations simple for a lean team;
 *   add CHECK constraints later if needed — see infra/supabase/migration-plan.md).
 * - JSONB columns default to '{}' / '[]'.
 *
 * PRIVACY: PII (phone, name) lives ONLY in `workers`. It must never be copied
 * into `events`, `audit_logs`, `ai_jobs`, or sent to an LLM. RLS will lock these
 * tables down (see infra/supabase/rls-plan.md) — Phase 1 access is via the
 * backend service role only.
 */

import { workerConsents, workerCredentials, workerDevices, workers } from "./worker";
import { skillAliases, skillRelated, skills, unresolvedPhrases } from "./skill";
import { jobDomainAliases, jobDomains, workerOccupations } from "./occupation";
import { jobDomainSkills, jobPostingSkills, workerProfileSkills } from "./taxonomy";
import {
  skillCandidateMatches,
  skillCandidateSources,
  skillCandidates,
  skillDiscoveryRuns,
} from "./skill-discovery";
import {
  profilingFamilies,
  profilingFamilyBindings,
  questionPackItems,
  questionPackOptions,
  questionPacks,
} from "./question-pack";
import { chatMessages, chatSessions, voiceNotes } from "./chat";
import { workerPackAnswers } from "./pack-answer";
import { workerResumeImports } from "./resume-import";
import { profilingVoiceAnswers, workerAttributes } from "./profiling";
import { workerEmployment, workerEmploymentRole } from "./employment";
import { workerCertificates, workerEducations, workerTrainings } from "./qualification";
import { profileCorrections } from "./profile-correction";
import { adminCandidateIndex, adminCandidateIndexCursor } from "./admin-candidate-index";
import { workerAdminOverrides } from "./admin-override";
import { workerInstituteLinks, workerOrigins } from "./institute-link";
import {
  instituteApplications,
  instituteCompanies,
  instituteSearchGrants,
} from "./institute-campus";
import { workerProfilingTiers } from "./worker-profiling-tier";
import { workerResumeSkins } from "./worker-resume-skin";
import { payerApplicantStages } from "./payer-applicant-stage";
import { outboundSignals } from "./outbound-signal";
import { workerActivity } from "./worker-activity";
import { workerSearchExits } from "./worker-search-exit";
import { hires } from "./hire";
import { payOnJoiningHires } from "./pay-on-joining";
import { unlockOutcomes } from "./unlock-outcome";
import { stillLookingChecks } from "./still-looking";
import { payerPhoneProofs } from "./payer-phone-proof";
import { numbersRecomputeLog, numbersWeekly } from "./numbers-weekly";
import { creditCallLog } from "./credit-call-log";
import { creditRulesConfig } from "./credit-rules";
import { rvmApplicantWaivers, rvmWaiverEndDates, rvmWaiverUses } from "./rvm-waivers";
import { contactReachAttempts, contactReachCases } from "./contact-reach";
import { paymentRefunds } from "./payment-refunds";
import { jobPostingChoices } from "./job-posting-choice";
import {
  creditNotes,
  invoiceNumberSeries,
  invoices,
  payerBillingDetails,
  sellerTaxConfig,
} from "./invoices";
import { paymentReceipts, receiptNumberSeries, sellerReceiptConfig } from "./receipts";
import { onlineInterviews, workerInstituteEmails } from "./online-interviews";
import { adminCampusLinks } from "./admin-campus-link";
import { adminAccessScopes, adminScopeGrants } from "./admin-scope";
import {
  managedHiringCallbackRequests,
  managedHiringInterest,
  managedHiringOrders,
} from "./managed-hiring";
import {
  studentImportBatches,
  studentImportRows,
  studentImportSubjects,
  studentMoveConsents,
  studentResumeImports,
  studentVisibility,
  workerFieldSources,
} from "./student-move";
import { jobPostingWorkerVisibility } from "./job-worker-visibility";
import { payerLogos } from "./payer-logo";
import { campusTrades, jobPostingAudienceDecisions } from "./admin-job-audience";
import { tradeRelease } from "./trade-release";
import { appReleasePolicy } from "./app-release-policy";
import { launchTestCohort, launchTestShares } from "./launch-test";
import { companyImportBatches, companyImportNotices, companyImportRows } from "./company-import";
import { companionConversationSummaries, companionMessages } from "./companion";
import { workerLanguages } from "./language";
import { workerPortfolio } from "./portfolio";
import {
  generatedResumes,
  profileQuestions,
  profiles,
  questions,
  workerAnswers,
  workerProfiles,
} from "./profile";
import { applications, jobPostings, jobs } from "./job";
import {
  creditLedger,
  creditLots,
  payerCapacity,
  payerCredits,
  payerFormDrafts,
  payerJobPostingChatMessages,
  payerJobPostingChatSessions,
  payerMembers,
  payerOrgs,
  payers,
  paymentOrders,
  planQuotaTopups,
  postingBoosts,
  postingPlans,
  pricingCatalog,
  relayMessages,
  resumeDisclosures,
  unlockRouting,
  unlocks,
} from "./payer";
import { jobReach, jobReachWiden, matchConfig, workerIndustryTenure, workerSkills } from "./match";
import { learnLabels, learnLabelsCursor } from "./learn";
import {
  agencyInvites,
  agencyKyc,
  agencyPayoutAccruals,
  agencyPayoutRequests,
  invites,
  referralBonusAccruals,
  referralClicks,
  referralLinks,
} from "./referral";
import {
  adminUsers,
  aiJobs,
  auditLogs,
  events,
  paceStates,
  pushDeliveries,
  workerFlags,
} from "./ops";
import {
  agencyProfiles,
  employerProfiles,
  payerCapabilities,
  payerMemberInvites,
} from "./payer-onboarding";
import { platformAiCostTotals, sessionAiCostTotals, workerAiCostTotals } from "./ai-cost";
import { profileCompletionLedger } from "./cost-ledger";
import { workerFeedback } from "./feedback";
import { aiCallTraces } from "./ai-trace";
import { deleteForensics } from "./delete-forensics";
import { jobPostingInstituteReviews, rvmTargetingOptions } from "./job-audience";
import { campusDriveRequestErasures, campusDriveRequests } from "./campus-drive";
import { featurePilotPayers, featurePilotSubjects } from "./feature-pilot";
import { displayPrefs } from "./display-prefs";

export * from "./worker";
export * from "./skill";
export * from "./occupation";
export * from "./taxonomy";
export * from "./skill-discovery";
export * from "./question-pack";
export * from "./chat";
export * from "./pack-answer";
export * from "./resume-import";
export * from "./profiling";
export * from "./employment";
export * from "./qualification";
export * from "./language";
export * from "./portfolio";
export * from "./profile";
export * from "./profile-correction";
export * from "./worker-profiling-tier";
export * from "./worker-resume-skin";
export * from "./payer-applicant-stage";
export * from "./companion";
export * from "./job";
export * from "./payer";
export * from "./match";
export * from "./referral";
export * from "./ops";
export * from "./payer-onboarding";
export * from "./delete-forensics";
export * from "./ai-cost";
export * from "./cost-ledger";
export * from "./feedback";
export * from "./ai-trace";
export * from "./learn";
export * from "./admin-candidate-index";
// #2561 / ADR-0062 §3.1 — the admin correction layer.
export * from "./admin-override";
// #2752 — the institute (Campus) student link and where a worker came from.
export * from "./institute-link";
// #2746 — job audience review, RVM targeting options, campus-drive requests, the pilot list.
export * from "./job-audience";
export * from "./campus-drive";
export * from "./feature-pilot";
// #2752 — named-company search grants and Campus applications.
export * from "./institute-campus";
// #2819 — one login's display preference (the theme).
export * from "./display-prefs";
// #2747 — marks BadaBhai owes another system (the RVM selection signal).
export * from "./outbound-signal";
// #2753 - the days a worker was active (the one read of his last-active day).
export * from "./worker-activity";
// #2753 item 6 — a worker who left company search.
export * from "./worker-search-exit";
// #2753 item 9 — one hire record per company, worker and posting.
export * from "./hire";
// #2753 item 11 — the pay-on-joining pilot's hire record (admin-written, money in paise).
export * from "./pay-on-joining";
// #2753 item 10 — what became of one opened contact (the company follow-up).
export * from "./unlock-outcome";
// #2753 item 5 — the monthly "still looking?" check (one row per prompt).
export * from "./still-looking";
// #2754 item 3 — a company proved the phone on its account (one account per proven phone).
export * from "./payer-phone-proof";
// #2755 items 4 and 11 — the numbers screen's weekly snapshot and its recompute log.
export * from "./numbers-weekly";
// #2755 item 8 — the out-of-credits call log (one row per call, a closed result code).
export * from "./credit-call-log";
export * from "./credit-rules";
// #2750 item 5 - the placement team's waivers of the contact cost, and their uses.
export * from "./rvm-waivers";
// #2750 item 7 - the couldn't-reach guarantee: cases and the desk's call attempts.
export * from "./contact-reach";
// #2750 item 10 - admin refunds of real paid packs.
export * from "./payment-refunds";
// #2751 items 1 to 3 - which posting button a company tapped, one row per posting.
export * from "./job-posting-choice";
// #2751 items 4 to 13 - Managed Hiring: the orders, the phone-confirmed tracker, callback requests.
export * from "./managed-hiring";
// #2887 - moving RVM students into BadaBhai: the import ledger, field sources and visibility.
export * from "./student-move";
// #2891 - BadaBhai worker visibility of a Campus-origin posting (off until an admin opens it).
export * from "./job-worker-visibility";
export * from "./payer-logo";
// #2956 / #2957 - an admin decides where each job shows; the trades RVM trains (who may go to Campus).
export * from "./admin-job-audience";
export * from "./trade-release";
// #3048 - the minimum supported app build per app and platform (the 426 guard, GET /app-config).
export * from "./app-release-policy";
// #2755 item 9 — launch test A: the factories, what each was sent, its payment link and result.
export * from "./launch-test";
// #2754 item 4 — the Campus company import: one row per batch, one row per source record moved.
export * from "./company-import";
// #2749 part 4 - GST invoices and credit notes: the seller row, billing details, the number series.
export * from "./invoices";
// #3223 - payment receipts while the seller is not GST-registered: the seller row, the series.
export * from "./receipts";
// #3227 - online interviews (Google Meet) for Campus students, and the student email they need.
export * from "./online-interviews";
// #3240 - Campus admin single sign-on links (ADR-0074).
export * from "./admin-campus-link";
export * from "./admin-scope";

// ---------------------------------------------------------------------------
// Inferred row types (select / insert) for use across services.
// ---------------------------------------------------------------------------
export type Worker = typeof workers.$inferSelect;
export type NewWorker = typeof workers.$inferInsert;
export type Payer = typeof payers.$inferSelect;
export type NewPayer = typeof payers.$inferInsert;
export type Invite = typeof invites.$inferSelect;
export type NewInvite = typeof invites.$inferInsert;
export type WorkerConsent = typeof workerConsents.$inferSelect;
export type NewWorkerConsent = typeof workerConsents.$inferInsert;
export type WorkerDevice = typeof workerDevices.$inferSelect;
export type NewWorkerDevice = typeof workerDevices.$inferInsert;
export type PushDelivery = typeof pushDeliveries.$inferSelect;
export type NewPushDelivery = typeof pushDeliveries.$inferInsert;
export type WorkerCredential = typeof workerCredentials.$inferSelect;
export type NewWorkerCredential = typeof workerCredentials.$inferInsert;
export type WorkerProfile = typeof workerProfiles.$inferSelect;
export type NewWorkerProfile = typeof workerProfiles.$inferInsert;
export type ChatSession = typeof chatSessions.$inferSelect;
export type NewChatSession = typeof chatSessions.$inferInsert;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type NewChatMessage = typeof chatMessages.$inferInsert;
export type VoiceNote = typeof voiceNotes.$inferSelect;
export type NewVoiceNote = typeof voiceNotes.$inferInsert;
export type WorkerAttribute = typeof workerAttributes.$inferSelect;
export type NewWorkerAttribute = typeof workerAttributes.$inferInsert;
export type WorkerEmployment = typeof workerEmployment.$inferSelect;
export type NewWorkerEmployment = typeof workerEmployment.$inferInsert;
export type WorkerEmploymentRole = typeof workerEmploymentRole.$inferSelect;
export type NewWorkerEmploymentRole = typeof workerEmploymentRole.$inferInsert;
export type ProfilingVoiceAnswer = typeof profilingVoiceAnswers.$inferSelect;
export type NewProfilingVoiceAnswer = typeof profilingVoiceAnswers.$inferInsert;
export type GeneratedResume = typeof generatedResumes.$inferSelect;
export type NewGeneratedResume = typeof generatedResumes.$inferInsert;
export type EventRow = typeof events.$inferSelect;
export type NewEventRow = typeof events.$inferInsert;
export type AiJob = typeof aiJobs.$inferSelect;
export type NewAiJob = typeof aiJobs.$inferInsert;
export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;
export type Profile = typeof profiles.$inferSelect;
export type NewProfile = typeof profiles.$inferInsert;
export type Question = typeof questions.$inferSelect;
export type NewQuestion = typeof questions.$inferInsert;
export type ProfileQuestion = typeof profileQuestions.$inferSelect;
export type NewProfileQuestion = typeof profileQuestions.$inferInsert;
export type WorkerAnswer = typeof workerAnswers.$inferSelect;
export type NewWorkerAnswer = typeof workerAnswers.$inferInsert;
export type JobPosting = typeof jobPostings.$inferSelect;
export type NewJobPosting = typeof jobPostings.$inferInsert;
export type Job = typeof jobs.$inferSelect;
export type NewJob = typeof jobs.$inferInsert;
export type Application = typeof applications.$inferSelect;
export type NewApplication = typeof applications.$inferInsert;
export type Unlock = typeof unlocks.$inferSelect;
export type NewUnlock = typeof unlocks.$inferInsert;
export type PayerCredit = typeof payerCredits.$inferSelect;
export type NewPayerCredit = typeof payerCredits.$inferInsert;
export type CreditLedger = typeof creditLedger.$inferSelect;
export type NewCreditLedger = typeof creditLedger.$inferInsert;
// #2749 — a wallet's balance as expiring lots (migration 0174).
export type CreditLot = typeof creditLots.$inferSelect;
export type NewCreditLot = typeof creditLots.$inferInsert;
export type UnlockRouting = typeof unlockRouting.$inferSelect;
export type NewUnlockRouting = typeof unlockRouting.$inferInsert;
// E0 — the payer↔worker in-app relay message store (docs/agent/phases/E0_BUILD.md item 2).
export type RelayMessage = typeof relayMessages.$inferSelect;
export type NewRelayMessage = typeof relayMessages.$inferInsert;
export type PricingCatalogRow = typeof pricingCatalog.$inferSelect;
export type NewPricingCatalogRow = typeof pricingCatalog.$inferInsert;
export type PostingPlan = typeof postingPlans.$inferSelect;
export type NewPostingPlan = typeof postingPlans.$inferInsert;
export type PostingBoost = typeof postingBoosts.$inferSelect;
export type NewPostingBoost = typeof postingBoosts.$inferInsert;
export type PlanQuotaTopup = typeof planQuotaTopups.$inferSelect;
export type NewPlanQuotaTopup = typeof planQuotaTopups.$inferInsert;
export type ResumeDisclosure = typeof resumeDisclosures.$inferSelect;
export type NewResumeDisclosure = typeof resumeDisclosures.$inferInsert;
export type PayerCapacity = typeof payerCapacity.$inferSelect;
export type NewPayerCapacity = typeof payerCapacity.$inferInsert;
export type PaceState = typeof paceStates.$inferSelect;
export type NewPaceState = typeof paceStates.$inferInsert;
export type AgencyInvite = typeof agencyInvites.$inferSelect;
export type NewAgencyInvite = typeof agencyInvites.$inferInsert;
export type AdminUser = typeof adminUsers.$inferSelect;
export type NewAdminUser = typeof adminUsers.$inferInsert;
export type WorkerFlag = typeof workerFlags.$inferSelect;
export type NewWorkerFlag = typeof workerFlags.$inferInsert;
export type PayerOrg = typeof payerOrgs.$inferSelect;
export type NewPayerOrg = typeof payerOrgs.$inferInsert;
export type PayerMember = typeof payerMembers.$inferSelect;
export type NewPayerMember = typeof payerMembers.$inferInsert;

export type PaymentOrder = typeof paymentOrders.$inferSelect;
export type NewPaymentOrder = typeof paymentOrders.$inferInsert;
export type ReferralBonusAccrual = typeof referralBonusAccruals.$inferSelect;
export type NewReferralBonusAccrual = typeof referralBonusAccruals.$inferInsert;

export type JobReach = typeof jobReach.$inferSelect;
export type NewJobReach = typeof jobReach.$inferInsert;

export type WorkerSkill = typeof workerSkills.$inferSelect;
export type NewWorkerSkill = typeof workerSkills.$inferInsert;
export type WorkerIndustryTenure = typeof workerIndustryTenure.$inferSelect;
export type NewWorkerIndustryTenure = typeof workerIndustryTenure.$inferInsert;

export type Skill = typeof skills.$inferSelect;
export type NewSkill = typeof skills.$inferInsert;
export type SkillRelated = typeof skillRelated.$inferSelect;
export type NewSkillRelated = typeof skillRelated.$inferInsert;
export type SkillAlias = typeof skillAliases.$inferSelect;
export type NewSkillAlias = typeof skillAliases.$inferInsert;
export type UnresolvedPhrase = typeof unresolvedPhrases.$inferSelect;

export type JobDomain = typeof jobDomains.$inferSelect;
export type NewJobDomain = typeof jobDomains.$inferInsert;
export type JobDomainAlias = typeof jobDomainAliases.$inferSelect;
export type NewJobDomainAlias = typeof jobDomainAliases.$inferInsert;
export type JobDomainSkill = typeof jobDomainSkills.$inferSelect;
export type NewJobDomainSkill = typeof jobDomainSkills.$inferInsert;
export type WorkerProfileSkill = typeof workerProfileSkills.$inferSelect;
export type NewWorkerProfileSkill = typeof workerProfileSkills.$inferInsert;
export type JobPostingSkill = typeof jobPostingSkills.$inferSelect;
export type NewJobPostingSkill = typeof jobPostingSkills.$inferInsert;

export type SkillDiscoveryRun = typeof skillDiscoveryRuns.$inferSelect;
export type NewSkillDiscoveryRun = typeof skillDiscoveryRuns.$inferInsert;
export type SkillCandidate = typeof skillCandidates.$inferSelect;
export type NewSkillCandidate = typeof skillCandidates.$inferInsert;
export type SkillCandidateSource = typeof skillCandidateSources.$inferSelect;
export type NewSkillCandidateSource = typeof skillCandidateSources.$inferInsert;
export type SkillCandidateMatch = typeof skillCandidateMatches.$inferSelect;
export type NewSkillCandidateMatch = typeof skillCandidateMatches.$inferInsert;
export type ProfilingFamily = typeof profilingFamilies.$inferSelect;
export type NewProfilingFamily = typeof profilingFamilies.$inferInsert;
export type ProfilingFamilyBinding = typeof profilingFamilyBindings.$inferSelect;
export type NewProfilingFamilyBinding = typeof profilingFamilyBindings.$inferInsert;
export type QuestionPack = typeof questionPacks.$inferSelect;
export type NewQuestionPack = typeof questionPacks.$inferInsert;
export type QuestionPackItem = typeof questionPackItems.$inferSelect;
export type NewQuestionPackItem = typeof questionPackItems.$inferInsert;
export type QuestionPackOption = typeof questionPackOptions.$inferSelect;
export type NewQuestionPackOption = typeof questionPackOptions.$inferInsert;
export type WorkerPackAnswer = typeof workerPackAnswers.$inferSelect;
export type NewWorkerPackAnswer = typeof workerPackAnswers.$inferInsert;
export type WorkerResumeImport = typeof workerResumeImports.$inferSelect;
export type NewWorkerResumeImport = typeof workerResumeImports.$inferInsert;
export type NewUnresolvedPhrase = typeof unresolvedPhrases.$inferInsert;

export type WorkerAiCostTotal = typeof workerAiCostTotals.$inferSelect;
export type NewWorkerAiCostTotal = typeof workerAiCostTotals.$inferInsert;
export type SessionAiCostTotal = typeof sessionAiCostTotals.$inferSelect;
export type NewSessionAiCostTotal = typeof sessionAiCostTotals.$inferInsert;
export type PlatformAiCostTotal = typeof platformAiCostTotals.$inferSelect;
export type NewPlatformAiCostTotal = typeof platformAiCostTotals.$inferInsert;
export type WorkerFeedback = typeof workerFeedback.$inferSelect;
export type NewWorkerFeedback = typeof workerFeedback.$inferInsert;
export type AiCallTrace = typeof aiCallTraces.$inferSelect;
export type NewAiCallTrace = typeof aiCallTraces.$inferInsert;

/** All tables, handy for migrations/tests. */
export const schema = {
  workers,
  workerConsents,
  payers,
  workerProfiles,
  // #1311 — per-field extracted-correction audit facts (migration 0117). Present on
  // every migrated database, so it belongs in this object as well as the `export *` above.
  profileCorrections,
  // Tiered profiling — the tier each worker profiled at (migration 0126).
  workerProfilingTiers,
  // #1801 — the résumé skin each worker chose (migration 0128).
  workerResumeSkins,
  // Owner ruling 2026-10-07 — the payer applicant pipeline board (migration 0134).
  payerApplicantStages,
  // #2297 — the Bada Bhai chat's 7-day conversation and its rolling summary (migration 0135).
  companionMessages,
  companionConversationSummaries,
  chatSessions,
  voiceNotes,
  chatMessages,
  generatedResumes,
  events,
  aiJobs,
  auditLogs,
  profiles,
  questions,
  profileQuestions,
  workerAnswers,
  jobPostings,
  jobs,
  applications,
  unlocks,
  payerCredits,
  // #2749 — the lots a balance is made of (migration 0174).
  creditLots,
  creditLedger,
  unlockRouting,
  relayMessages,
  pricingCatalog,
  postingPlans,
  postingBoosts,
  planQuotaTopups,
  resumeDisclosures,
  payerCapacity,
  invites,
  paceStates,
  agencyInvites,
  agencyKyc,
  agencyPayoutRequests,
  agencyPayoutAccruals,
  adminUsers,
  workerFlags,
  workerDevices,
  pushDeliveries,
  workerCredentials,
  payerOrgs,
  payerMembers,
  skills,
  skillAliases,
  skillRelated,
  workerSkills,
  workerIndustryTenure,
  jobDomains,
  jobDomainAliases,
  jobDomainSkills,
  workerProfileSkills,
  jobPostingSkills,
  skillDiscoveryRuns,
  skillCandidates,
  skillCandidateSources,
  skillCandidateMatches,
  profilingFamilies,
  profilingFamilyBindings,
  questionPacks,
  questionPackItems,
  questionPackOptions,
  workerPackAnswers,
  workerResumeImports,
  jobReach,
  matchConfig,
  paymentOrders,
  referralBonusAccruals,
  unresolvedPhrases,
  payerJobPostingChatSessions,
  payerJobPostingChatMessages,
  payerFormDrafts,
  referralLinks,
  referralClicks,
  workerAttributes,
  workerEmployment,
  workerEmploymentRole,
  workerCertificates,
  workerEducations,
  workerTrainings,
  workerLanguages,
  workerPortfolio,
  // Layer A (f) — the worker's declared secondary occupations (migration 0114). Present on
  // every migrated database, so it belongs in this object as well as the `export *` above.
  workerOccupations,
  profilingVoiceAnswers,
  workerAiCostTotals,
  sessionAiCostTotals,
  platformAiCostTotals,
  workerFeedback,
  aiCallTraces,
  // GAP-DB-21 — declared 2026-08-20 (owner ruling: keep and model). Nothing reads them.
  agencyProfiles,
  employerProfiles,
  payerCapabilities,
  payerMemberInvites,
  // #1110 — declared by 0086 once the owner ruled the deletion trail stays. It belongs in
  // THIS object, not only in the `export *` above: drizzle-kit reads the module's exports
  // (so the snapshot always had it), but `schema` is hand-maintained and is what the RLS
  // no-drift E2E counts against the live `pg_tables`. Missing here, a table that exists on
  // every database reads as model drift.
  deleteForensics,
  // Policy 27 widen-expiry provenance (0090) + LEARN label store (0091) — same rule as
  // deleteForensics above: present on every migrated database, so they belong here.
  jobReachWiden,
  learnLabels,
  learnLabelsCursor,
  // B4 (#2557) — the admin candidate read table + projector cursor (migration
  // 0156). Present on every migrated database, so they belong here as well as
  // the `export *` above.
  adminCandidateIndex,
  adminCandidateIndexCursor,
  // B2 (#2555) - the completed-profile ledger (migration 0158). Present on every
  // migrated database, so it belongs in this object as well as the `export *` above.
  profileCompletionLedger,
  // #2561 / ADR-0062 §3.1 - the admin correction layer (migration 0160).
  workerAdminOverrides,
  // #2752 - the institute student link and the worker's origin (migration 0161).
  workerInstituteLinks,
  workerOrigins,
  // #2746 - job audience review, RVM targeting options, campus-drive requests and the
  // pilot list (migration 0162).
  jobPostingInstituteReviews,
  rvmTargetingOptions,
  campusDriveRequests,
  // #2811 - the erasure signal Campus reads for each deleted drive request.
  campusDriveRequestErasures,
  featurePilotPayers,
  // #2752 - named-company search grants and Campus applications (migration 0163).
  instituteSearchGrants,
  instituteApplications,
  instituteCompanies,
  // #2820 - the pilot list for workers and admins behind THEME_ROLLOUT (migration 0164).
  featurePilotSubjects,
  // #2819 - one login's theme: a worker, a company or agency login, an admin (migration 0165).
  displayPrefs,
  // #2747 - marks owed to RVM, sent once (migration 0167).
  outboundSignals,
  // #2753 - the days a worker was active, one row per IST day (migration 0168).
  workerActivity,
  // #2753 item 6 - a worker who left company search (migration 0169).
  workerSearchExits,
  // #2753 item 9 - one hire record per company, worker and posting (behind HIRE_RECORDS_ENABLED).
  hires,
  // #2753 item 11 - the pay-on-joining pilot's hire record (migration 0171).
  payOnJoiningHires,
  // #2753 item 10 - one follow-up answer per opened contact (behind UNLOCK_FOLLOWUP_ENABLED).
  unlockOutcomes,
  // #2753 item 5 - the monthly "still looking?" check (behind STILL_LOOKING_CHECK_ENABLED).
  stillLookingChecks,
  // #2754 item 3 - a company proved its sign-in phone (read only while PAYER_SMS_OTP_ENABLED is on).
  payerPhoneProofs,
  // #2755 - the numbers screen's weekly snapshot and its recompute log (behind ADMIN_NUMBERS_ENABLED).
  numbersWeekly,
  numbersRecomputeLog,
  // #2755 item 8 - the out-of-credits call log (behind ADMIN_NUMBERS_ENABLED).
  creditCallLog,
  // #2750 item 1 - the credit rules settings, one row per revision (read only while CREDIT_RULES_ROLLOUT is on).
  creditRulesConfig,
  // #2750 item 5 - the placement team's waivers and the opens they paid for (read only while CREDIT_RULES_ROLLOUT is on).
  rvmApplicantWaivers,
  rvmWaiverUses,
  // #2778 - the last day a waiver applies (read and written only while RVM_WAIVER_END_DATES_ENABLED is on).
  rvmWaiverEndDates,
  // #2750 item 7 - the couldn't-reach cases and the desk's call attempts (read only while CREDIT_RULES_ROLLOUT is on).
  contactReachCases,
  contactReachAttempts,
  // #2750 item 10 - admin refunds of real paid packs (read only once credit notes exist).
  paymentRefunds,
  // #2751 items 1 to 3 - the posting choice, one row per posting (read and written only while POSTING_CHOICE_ROLLOUT is on).
  jobPostingChoices,
  // #2751 items 4 to 13 - Managed Hiring orders, their trackers and callback requests (read and written only while MANAGED_HIRING_ROLLOUT is on).
  managedHiringOrders,
  managedHiringInterest,
  managedHiringCallbackRequests,
  // #2887 - the bulk student move: import ledger, field source markers, visibility (read only while STUDENT_MOVE_ENABLED is on).
  studentImportBatches,
  studentImportRows,
  studentImportSubjects,
  workerFieldSources,
  studentVisibility,
  // #3125 - the student's own consent to the move (read only while STUDENT_MOVE_CONSENT_ENABLED is on, or by the import CLI).
  studentMoveConsents,
  // #3125 item 4 - a moved student's own Campus résumé (written by the import CLI, read by the API sweep, both only while STUDENT_RESUME_IMPORT_ENABLED is on).
  studentResumeImports,
  // #2755 item 9 - launch test A records (read and written only while ADMIN_NUMBERS_ENABLED is on).
  launchTestCohort,
  launchTestShares,
  // #2754 item 4 - the Campus company import ledger (written only by import-campus-companies.cli).
  companyImportBatches,
  companyImportRows,
  // #2787 - the send log of the first sign-in message to a moved company (written only by the import CLI).
  companyImportNotices,
  // #2891 - a Campus-origin posting held from BadaBhai workers until an admin opens it (read by reachesBadaBhaiWorkers).
  jobPostingWorkerVisibility,
  // #2956 / #2957 - the admin audience decision and the Campus trade list (read only while ADMIN_JOB_AUDIENCE_ENABLED is on).
  jobPostingAudienceDecisions,
  campusTrades,
  // #3002 - the per-trade release switch (no row reads as off; the 16 live kinds are seeded on).
  tradeRelease,
  // #3048 - the minimum supported app build (seeded at 0 for every app and platform: blocks nobody).
  appReleasePolicy,
  // #2749 part 4 - GST invoices and credit notes (the settle writes an invoice in a savepoint; refunds a credit note).
  sellerTaxConfig,
  payerBillingDetails,
  invoiceNumberSeries,
  invoices,
  creditNotes,
  // #3223 - payment receipts while the seller is not GST-registered (the settle writes one in a savepoint).
  sellerReceiptConfig,
  receiptNumberSeries,
  paymentReceipts,
  // #3227 - online interviews for Campus students (read only while ONLINE_INTERVIEWS_ROLLOUT is on).
  workerInstituteEmails,
  onlineInterviews,
  // #3240 - Campus admin SSO links (every reader treats a missing table as no links).
  adminCampusLinks,
  // #3242 - per-admin row scopes for Campus Job Admins (missing tables read as no grants).
  adminAccessScopes,
  adminScopeGrants,
  // #3115 - a company's logo key in the private COMPANY_LOGOS_BUCKET (written only while the bucket is set).
  payerLogos,
};
