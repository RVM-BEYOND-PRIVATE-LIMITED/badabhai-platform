/**
 * #3272 (owner ruling 17 Dec 2026, option A) — a LATER Campus batch refreshes the details of an
 * account the move CREATED, so edits a company made on Campus before Campus closed are not lost.
 *
 * WHAT. Four fields: the company NAME, the CONTACT PERSON, the CITY (the employer's
 * `hiring_locations`, the agency's `operating_cities`, which is where the import put it) and the
 * GSTIN. NEVER the sign-in phone or e-mail: those decide who controls the account, so only the
 * company changes them, after signing in. Address and state were never carried and still are not.
 *
 * WHEN A FIELD IS REFRESHED. Only if NOBODY changed it on BadaBhai since the company was imported.
 * "Changed on BadaBhai" is read from the event trail, which every edit path already writes with its
 * `changed_fields` (keys only): `payer.account_updated` (the company renames itself),
 * `payer.company_profile_completed` (the company's registration form or profile edit) and
 * `payer.company_updated` (an admin's edit). The window starts at the company's ledger row
 * (written in the transaction that created the account). No snapshot, no migration.
 *
 * NEVER DESTRUCTIVE. An empty or invalid Campus value never clears a BadaBhai value. A GSTIN that
 * another BadaBhai company already holds is never written (`gstin_on_badabhai`), as at the import.
 * An account the move only MATCHED (it existed before) is never touched: the caller passes only
 * created ones. Not undone by `--rollback`: the event records which keys moved, never the values.
 *
 * One `payer.campus_details_refreshed` per company that changed (system actor, keys only), in the
 * company's own import transaction, keyed on the company and the batch.
 */
import { and, eq, gt, inArray, ne } from "drizzle-orm";
import {
  agencyProfiles,
  employerProfiles,
  events,
  payers,
  type Database,
  type PayerRole,
} from "@badabhai/db";
import type { CompanyChangedField, PayloadInputOf } from "@badabhai/event-schema";
import type { EventsService } from "../../events/events.service";
import type { PiiCryptoService } from "../../common/pii-crypto.service";
import type { PayersRepository } from "../payers.repository";
import type { PayerOrgsRepository } from "../payer-orgs.repository";
import { restampCompanyDriveRequests } from "../../campus-drives/campus-drive-feed-stamp";
import type { CampusCompany } from "./bundle.schema";
import type { OpenBatch } from "./import-ledger.repository";

export const REFRESH_FIELDS = ["name", "contact_person", "city", "gstin"] as const;
export type RefreshField = (typeof REFRESH_FIELDS)[number];

/** The BadaBhai edit keys (`changed_fields`) that mean "this field was changed on BadaBhai". */
export const BADABHAI_EDIT_KEYS: Readonly<Record<RefreshField, readonly CompanyChangedField[]>> = {
  name: ["org_name"],
  contact_person: ["contact_person"],
  // The registration form names `hq_city` and fills the city list from it.
  city: ["hq_city", "hiring_locations", "operating_cities"],
  gstin: ["gst_number"],
};

/** The events whose `changed_fields` record an edit on BadaBhai (company or admin). */
export const BADABHAI_EDIT_EVENTS = [
  "payer.account_updated",
  "payer.company_profile_completed",
  "payer.company_updated",
] as const;

export type FieldDecision =
  | "refresh"
  | "kept_badabhai_edit"
  | "same"
  | "no_campus_value"
  | "gstin_on_badabhai";

/** BadaBhai's current values, decrypted at this boundary (never logged). */
export interface CurrentDetails {
  name: string | null;
  contactPerson: string | null;
  cities: readonly string[];
  gstinHash: string | null;
}

/** Campus's values from the fresh bundle, cleaned as the import cleans them. */
export interface CampusDetails {
  name: string | null;
  contactPerson: string | null;
  city: string | null;
  /** Already through `cleanGstin`: null when absent or not a GSTIN. */
  gstin: string | null;
}

const clean = (v: string | null | undefined): string | null => {
  const t = v?.trim();
  return t ? t : null;
};

export function campusDetailsOf(
  company: CampusCompany,
  cleanGstin: (v: string | null | undefined) => string | null,
): CampusDetails {
  return {
    name: clean(company.name),
    contactPerson: clean(company.contact.name),
    city: clean(company.profile.city),
    gstin: cleanGstin(company.gst?.gstin),
  };
}

/**
 * The rule, pure: per field, refresh it or say why not. `edited` is the set of BadaBhai edit keys
 * since the import. The GSTIN clash is the caller's (it needs the database).
 */
export function decideRefresh(
  current: CurrentDetails,
  campus: CampusDetails,
  edited: ReadonlySet<string>,
  hashGstin: (gstin: string) => string,
): Record<RefreshField, FieldDecision> {
  const touched = (f: RefreshField) => BADABHAI_EDIT_KEYS[f].some((k) => edited.has(k));
  const decide = (f: RefreshField, next: string | null, same: (n: string) => boolean): FieldDecision => {
    if (touched(f)) return "kept_badabhai_edit";
    if (next === null) return "no_campus_value";
    return same(next) ? "same" : "refresh";
  };
  return {
    name: decide("name", campus.name, (n) => n === current.name),
    contact_person: decide("contact_person", campus.contactPerson, (n) => n === current.contactPerson),
    city: decide("city", campus.city, (n) => current.cities.length === 1 && current.cities[0] === n),
    gstin: decide("gstin", campus.gstin, (n) => hashGstin(n) === current.gstinHash),
  };
}

export interface RefreshDeps {
  pii: PiiCryptoService;
  payers: PayersRepository;
  orgs: PayerOrgsRepository;
  events: EventsService;
}

export interface RefreshResult {
  decisions: Record<RefreshField, FieldDecision> | null;
  /** Why nothing was read, when `decisions` is null. */
  skipped: "no_account" | "no_profile" | null;
  refreshed: boolean;
}

/** The BadaBhai edit keys recorded for one company after `since`. */
export async function badabhaiEditsSince(
  tx: Database,
  payerId: string,
  since: Date,
): Promise<Set<string>> {
  const rows = await tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.subjectType, "payer"),
        eq(events.subjectId, payerId),
        inArray(events.eventName, [...BADABHAI_EDIT_EVENTS]),
        gt(events.occurredAt, since),
      ),
    );
  const keys = new Set<string>();
  for (const { payload } of rows) {
    const fields = (payload as { changed_fields?: unknown } | null)?.changed_fields;
    if (Array.isArray(fields)) for (const f of fields) if (typeof f === "string") keys.add(f);
  }
  return keys;
}

/** Another BadaBhai company (employer or agency) already holds this GSTIN. */
async function gstinHeldElsewhere(tx: Database, hash: string, payerId: string): Promise<boolean> {
  const [employer] = await tx
    .select({ id: employerProfiles.payerId })
    .from(employerProfiles)
    .where(and(eq(employerProfiles.gstNumberHash, hash), ne(employerProfiles.payerId, payerId)))
    .limit(1);
  if (employer) return true;
  const [agency] = await tx
    .select({ id: agencyProfiles.payerId })
    .from(agencyProfiles)
    .where(and(eq(agencyProfiles.gstNumberHash, hash), ne(agencyProfiles.payerId, payerId)))
    .limit(1);
  return agency !== undefined;
}

async function readCurrent(
  tx: Database,
  pii: PiiCryptoService,
  payerId: string,
): Promise<{ role: PayerRole; current: CurrentDetails } | "no_account" | "no_profile"> {
  const [account] = await tx
    .select({ role: payers.role, orgNameEnc: payers.orgNameEnc })
    .from(payers)
    .where(eq(payers.id, payerId))
    .limit(1);
  if (!account) return "no_account";
  const dec = (v: string | null) => (v ? pii.decrypt(v) : null);
  const strings = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  if (account.role === "employer") {
    const [p] = await tx
      .select({
        contactPersonEnc: employerProfiles.contactPersonEnc,
        cities: employerProfiles.hiringLocations,
        gstinHash: employerProfiles.gstNumberHash,
      })
      .from(employerProfiles)
      .where(eq(employerProfiles.payerId, payerId))
      .limit(1);
    if (!p) return "no_profile";
    return {
      role: "employer",
      current: {
        name: dec(account.orgNameEnc),
        contactPerson: dec(p.contactPersonEnc),
        cities: strings(p.cities),
        gstinHash: p.gstinHash,
      },
    };
  }
  const [p] = await tx
    .select({
      contactPersonEnc: agencyProfiles.contactPersonEnc,
      cities: agencyProfiles.operatingCities,
      gstinHash: agencyProfiles.gstNumberHash,
    })
    .from(agencyProfiles)
    .where(eq(agencyProfiles.payerId, payerId))
    .limit(1);
  if (!p) return "no_profile";
  return {
    role: "agent",
    current: {
      name: dec(account.orgNameEnc),
      contactPerson: dec(p.contactPersonEnc),
      cities: strings(p.cities),
      gstinHash: p.gstinHash,
    },
  };
}

/**
 * Refresh one created company inside its import transaction (the caller holds its ledger lock).
 * `since` is when the import placed it.
 */
export async function refreshCompanyDetails(
  tx: Database,
  deps: RefreshDeps,
  batch: OpenBatch,
  payerId: string,
  campus: CampusDetails,
  since: Date,
): Promise<RefreshResult> {
  const read = await readCurrent(tx, deps.pii, payerId);
  if (read === "no_account" || read === "no_profile") {
    return { decisions: null, skipped: read, refreshed: false };
  }
  const { role, current } = read;
  const edited = await badabhaiEditsSince(tx, payerId, since);
  const decisions = decideRefresh(current, campus, edited, (g) => deps.pii.hashGstin(g));

  let gstin: { enc: string; hash: string } | null = null;
  if (decisions.gstin === "refresh" && campus.gstin !== null) {
    const hash = deps.pii.hashGstin(campus.gstin);
    if (await gstinHeldElsewhere(tx, hash, payerId)) decisions.gstin = "gstin_on_badabhai";
    else gstin = { enc: deps.pii.encrypt(campus.gstin), hash };
  }

  const changed: CompanyChangedField[] = [];
  if (decisions.name === "refresh" && campus.name !== null) {
    // The ONE writer of the name, so its login lookup hash and search tokens move with it, then
    // the org row's copy follows (as the admin rename does).
    await deps.payers.update(payerId, { orgName: campus.name }, tx);
    await deps.orgs.syncNameFromRoot(payerId, tx);
    changed.push("org_name");
  }
  const contactPersonEnc =
    decisions.contact_person === "refresh" && campus.contactPerson !== null
      ? deps.pii.encrypt(campus.contactPerson)
      : undefined;
  const cities = decisions.city === "refresh" && campus.city !== null ? [campus.city] : undefined;
  if (contactPersonEnc !== undefined) changed.push("contact_person");
  if (cities !== undefined) changed.push(role === "employer" ? "hiring_locations" : "operating_cities");
  if (gstin !== null) changed.push("gst_number");

  if (contactPersonEnc !== undefined || cities !== undefined || gstin !== null) {
    const common = {
      updatedAt: new Date(),
      ...(contactPersonEnc !== undefined ? { contactPersonEnc } : {}),
      ...(gstin !== null ? { gstNumberEnc: gstin.enc, gstNumberHash: gstin.hash } : {}),
    };
    if (role === "employer") {
      await tx
        .update(employerProfiles)
        .set({ ...common, ...(cities !== undefined ? { hiringLocations: cities } : {}) })
        .where(eq(employerProfiles.payerId, payerId));
    } else {
      await tx
        .update(agencyProfiles)
        .set({ ...common, ...(cities !== undefined ? { operatingCities: cities } : {}) })
        .where(eq(agencyProfiles.payerId, payerId));
    }
  }
  if (gstin !== null) {
    // A GSTIN change re-stamps the company's drive requests, as the admin edit does.
    await restampCompanyDriveRequests(tx, payerId);
  }
  if (changed.length === 0) return { decisions, skipped: null, refreshed: false };

  const payload: PayloadInputOf<"payer.campus_details_refreshed"> = {
    payer_id: payerId,
    batch_id: batch.id,
    changed_fields: changed as PayloadInputOf<"payer.campus_details_refreshed">["changed_fields"],
  };
  await deps.events.emit({
    event_name: "payer.campus_details_refreshed",
    actor: { actor_type: "system", actor_id: null },
    subject: { subject_type: "payer", subject_id: payerId },
    payload,
    correlationId: batch.id,
    requestId: `campus-import:${batch.batchKey}`,
    idempotencyKey: `payer.campus_details_refreshed:${payerId}:${batch.id}`,
    tx,
  });
  return { decisions, skipped: null, refreshed: true };
}
