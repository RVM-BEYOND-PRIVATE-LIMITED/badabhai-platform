/** Counts-only summaries for the Directory pages and the dashboard. No PII, no names. */

export interface CountBucket {
  key: string;
  count: number;
}

export interface FacetBucket {
  value: string;
  count: number;
}

export interface LabelledFacetBucket extends FacetBucket {
  id: string;
  label: string;
}

export interface AdminCompaniesSummary {
  total: number;
  by_kind: CountBucket[];
  by_status: CountBucket[];
  by_verification: CountBucket[];
  new_30d: number;
}

export interface AdminCandidatesSummary {
  total: number;
  new_30d: number;
  by_status: CountBucket[];
  by_profile_status: CountBucket[];
  quick: {
    with_resume: number;
    sharing_consent: number;
    profile_ready: number;
    flagged: number;
    deletion_scheduled: number;
    is_test_account: number;
    institute_linked: number;
  };
  facets: {
    trades: LabelledFacetBucket[];
    roles: LabelledFacetBucket[];
    domains: LabelledFacetBucket[];
    cities: FacetBucket[];
    states: FacetBucket[];
    languages: FacetBucket[];
    availability: FacetBucket[];
    shifts: FacetBucket[];
    education: FacetBucket[];
    skills: FacetBucket[];
  };
}

export interface AdminStudentGroupFacet {
  value: string;
  count: number;
  visible: number;
  hidden: number;
}

export interface AdminStudentsSummary {
  total: number;
  visible: number;
  hidden: number;
  import_runs: AdminStudentGroupFacet[];
  branches: AdminStudentGroupFacet[];
  courses: AdminStudentGroupFacet[];
}
