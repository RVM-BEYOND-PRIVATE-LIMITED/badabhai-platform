import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/**
 * Counts-only summaries for the Directory pages and dashboard cards.
 * No names, phones or decrypted fields cross this seam.
 */

const countBucket = z.object({ key: z.string(), count: z.number() });
const facetBucket = z.object({ value: z.string(), count: z.number() });
const labelledFacetBucket = facetBucket.extend({ id: z.string(), label: z.string() });
const studentFacet = z.object({
  value: z.string(),
  count: z.number(),
  visible: z.number(),
  hidden: z.number(),
});

export const companiesSummarySchema = z.object({
  total: z.number(),
  by_kind: z.array(countBucket),
  by_status: z.array(countBucket),
  by_verification: z.array(countBucket),
  new_30d: z.number(),
});
export type CompaniesSummary = z.infer<typeof companiesSummarySchema>;

export const candidatesSummarySchema = z.object({
  total: z.number(),
  new_30d: z.number(),
  by_status: z.array(countBucket),
  by_profile_status: z.array(countBucket),
  quick: z.object({
    with_resume: z.number(),
    sharing_consent: z.number(),
    profile_ready: z.number(),
    flagged: z.number(),
    deletion_scheduled: z.number(),
    is_test_account: z.number(),
    institute_linked: z.number(),
  }),
  facets: z.object({
    trades: z.array(labelledFacetBucket),
    roles: z.array(labelledFacetBucket),
    domains: z.array(labelledFacetBucket),
    cities: z.array(facetBucket),
    states: z.array(facetBucket),
    languages: z.array(facetBucket),
    availability: z.array(facetBucket),
    shifts: z.array(facetBucket),
    education: z.array(facetBucket),
    skills: z.array(facetBucket),
  }),
});
export type CandidatesSummary = z.infer<typeof candidatesSummarySchema>;

export const studentsSummarySchema = z.object({
  total: z.number(),
  visible: z.number(),
  hidden: z.number(),
  import_runs: z.array(studentFacet),
  branches: z.array(studentFacet),
  courses: z.array(studentFacet),
});
export type StudentsSummary = z.infer<typeof studentsSummarySchema>;

export function getCompaniesSummary(): Promise<CompaniesSummary> {
  return adminFetch("/admin/directory/companies/summary", { schema: companiesSummarySchema });
}

export function getCandidatesSummary(): Promise<CandidatesSummary> {
  return adminFetch("/admin/directory/candidates/summary", { schema: candidatesSummarySchema });
}

export function getStudentsSummary(): Promise<StudentsSummary> {
  return adminFetch("/admin/directory/students/summary", { schema: studentsSummarySchema });
}

/** Sum one bucket by key. Missing keys mean zero, never "unknown". */
export function bucketCount(
  buckets: readonly { key: string; count: number }[],
  key: string,
): number {
  return buckets.find((b) => b.key === key)?.count ?? 0;
}
