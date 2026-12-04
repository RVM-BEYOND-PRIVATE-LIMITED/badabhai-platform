import { z } from "zod";

/** `GET /rvm-campus-jobs?city=&limit=` (#3119). */
export const RvmCampusJobsQuerySchema = z
  .object({
    city: z.string().trim().min(1).max(80).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type RvmCampusJobsQueryDto = z.infer<typeof RvmCampusJobsQuerySchema>;

/** What the card's button does: the course pitch for a worker, "Apply on Campus" for a student. */
export type RvmCampusJobAction =
  | { kind: "take_course"; label: string; url: string }
  | { kind: "apply_on_campus"; label: string; url: string };

export interface RvmCampusJobCard {
  id: string;
  title: string;
  role_kind: string | null;
  city: string | null;
  state: string | null;
  pay: { min: number | null; max: number | null; type: string | null };
  published_at: string | null;
  /** Always true: the app draws the card greyed and never offers apply, unlock or share. */
  campus_only: true;
  message: string;
  action: RvmCampusJobAction;
}

export interface RvmCampusJobsResponse {
  viewer: "worker" | "rvm_student";
  jobs: RvmCampusJobCard[];
}
