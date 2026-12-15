import { z } from "zod";
import { AdminDeviceTokenSchema, AdminTotpCodeSchema } from "../admin-auth.dto";

/** #3240 / ADR-0074 — the Campus admin SSO request bodies. Bounded before anything is hashed. */

/** The signed flow token admin-web keeps in its cookie (a JWT, well under 2 KB). */
const FlowTokenSchema = z.string().min(20).max(2048);
/** The state Campus echoed (43 base64url chars as we mint it). */
const StateSchema = z.string().min(20).max(256);
/** Campus's single-use code. Opaque to us. */
const CampusCodeSchema = z.string().min(1).max(512);

export const CampusSsoBeginSchema = z.object({ return_to: z.string().max(512).optional() }).strict();
export type CampusSsoBeginDto = z.infer<typeof CampusSsoBeginSchema>;

export const CampusSsoCompleteSchema = z
  .object({
    flow_token: FlowTokenSchema,
    state: StateSchema,
    code: CampusCodeSchema,
    device_token: AdminDeviceTokenSchema.optional(),
  })
  .strict();
export type CampusSsoCompleteDto = z.infer<typeof CampusSsoCompleteSchema>;

export const CampusSsoMfaVerifySchema = z
  .object({
    mfa_ticket: z.string().min(20).max(128),
    code: AdminTotpCodeSchema,
    trust_device: z.boolean().optional(),
  })
  .strict();
export type CampusSsoMfaVerifyDto = z.infer<typeof CampusSsoMfaVerifySchema>;

export const CampusLinkBeginSchema = z
  .object({ code: AdminTotpCodeSchema, return_to: z.string().max(512).optional() })
  .strict();
export type CampusLinkBeginDto = z.infer<typeof CampusLinkBeginSchema>;

export const CampusLinkCompleteSchema = z
  .object({ flow_token: FlowTokenSchema, state: StateSchema, code: CampusCodeSchema })
  .strict();
export type CampusLinkCompleteDto = z.infer<typeof CampusLinkCompleteSchema>;
