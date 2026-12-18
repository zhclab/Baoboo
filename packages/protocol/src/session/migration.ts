// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import {
  HANDLE_RE,
  IdSchema,
  RequestVersion,
  TimestampSchema,
  responseObject,
  tolerantEnum,
} from "../common.js";
import {
  GrantNameSchema,
  GrantSignatureSchema,
  GrantSourceSchema,
  GrantTimestampSchema,
  SignedGrantDocumentSchema,
} from "./grant.js";
import { SignedRevocationsSchema } from "./grant-revocations.js";

export const MIGRATION_CAPABILITY = "migration.v1" as const;

export const MIGRATION_LIMITS = {
  people_max: 500,
  people_per_page: 20,
  review_items_max: 200,
  label_max: 120,
} as const;


export const MIGRATION_ORIGINS = [
  "helper-dialog",
  "native-dialog",
  "setup-dialog",
  "terminal",
  "desktop-dialog",
  "desktop-accept",
  "cli-allow",
  "cli-seed",
  "none",
] as const;
export const MigrationOriginSchema = z.enum(MIGRATION_ORIGINS);
export type MigrationOrigin = z.infer<typeof MigrationOriginSchema>;
export const MIGRATION_WINDOW_ORIGINS = [
  "helper-dialog",
  "native-dialog",
  "setup-dialog",
  "terminal",
] as const satisfies readonly MigrationOrigin[];
export function isWindowOrigin(o: MigrationOrigin): boolean {
  return (MIGRATION_WINDOW_ORIGINS as readonly string[]).includes(o);
}

export const MIGRATION_UNTICKED_REASONS = ["added_without_window", "not_offerable"] as const;
export const MigrationUntickedReasonSchema = z.enum(MIGRATION_UNTICKED_REASONS);

const ProposalNameSchema = GrantNameSchema;

export const MigrationPersonSchema = z
  .strictObject({
    actor_id: IdSchema,
    grant_id: IdSchema,
    baoboo_id: z.string().regex(HANDLE_RE),
    name: ProposalNameSchema,
    kind: z.enum(["human", "agent"]),
    origin: MigrationOriginSchema,
    default_tick: z.boolean(),
    offerable: z.boolean(),
    reason: MigrationUntickedReasonSchema.optional(),
  })
  .superRefine((p, ctx) => {
    const expected = !p.offerable
      ? { tick: false, reason: "not_offerable" as const }
      : isWindowOrigin(p.origin)
        ? { tick: true, reason: undefined }
        : { tick: false, reason: "added_without_window" as const };
    if (p.default_tick !== expected.tick)
      ctx.addIssue({
        code: "custom",
        path: ["default_tick"],
        message: "does not follow from origin and offerable",
      });
    if (p.reason !== expected.reason)
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "does not follow from origin and offerable",
      });
  });
export type MigrationPerson = z.infer<typeof MigrationPersonSchema>;

export const MigrationProposalSchema = z
  .strictObject({
    v: z.literal(1),
    generation: z.int().min(1),
    ai_id: IdSchema,
    device_id: IdSchema,
    owner_id: IdSchema,
    owner_display: z.strictObject({
      name: ProposalNameSchema,
      baoboo_id: z.string().regex(HANDLE_RE),
    }),
    epoch: z.int().min(1),
    folded_rev_seq: z.int().min(0),
    issued_at: GrantTimestampSchema,
    source: GrantSourceSchema,
    people: z.array(MigrationPersonSchema).max(MIGRATION_LIMITS.people_max),
    keep_grant_ids: z.array(IdSchema).max(MIGRATION_LIMITS.people_max).optional(),
    owner: z.strictObject({
      session_default: z.literal(true),
      unconfined_default: z.literal(false),
    }),
    retired_counter: z.int().min(0),
  })
  .superRefine((p, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const actors = new Set<string>();
    const grantIds = new Set<string>(p.keep_grant_ids ?? []);
    if (grantIds.size !== (p.keep_grant_ids ?? []).length)
      issue(["keep_grant_ids"], "listed twice");
    p.people.forEach((x, i) => {
      if (x.actor_id === p.owner_id)
        issue(["people", i, "actor_id"], "the owner has owner rows, not a grant");
      if (actors.has(x.actor_id)) issue(["people", i, "actor_id"], "listed twice");
      actors.add(x.actor_id);
      if (grantIds.has(x.grant_id)) issue(["people", i, "grant_id"], "used twice");
      grantIds.add(x.grant_id);
    });
  });
export type MigrationProposal = z.infer<typeof MigrationProposalSchema>;

export const MigrationTicksSchema = z
  .strictObject({
    people: z.array(IdSchema).max(MIGRATION_LIMITS.people_max),
    owner_session: z.boolean(),
    owner_unconfined: z.boolean(),
  })
  .refine((t) => new Set(t.people).size === t.people.length, "a person ticked twice");
export type MigrationTicks = z.infer<typeof MigrationTicksSchema>;

export function defaultMigrationTicks(p: MigrationProposal): MigrationTicks {
  return {
    people: p.people.filter((x) => x.default_tick).map((x) => x.actor_id),
    owner_session: p.owner.session_default,
    owner_unconfined: p.owner.unconfined_default,
  };
}


const NonceSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);

export const ApproveMigrationRequestSchema = z.strictObject({
  v: z.literal(2),
  op: z.literal("approve_migration"),
  nonce: NonceSchema,
  key_dir: z.string().min(2).max(1000).startsWith("/"),
  prev: SignedGrantDocumentSchema.nullable(),
  log: SignedRevocationsSchema.nullable(),
  proposal: MigrationProposalSchema,
  timeout_s: z.int().min(1).max(610),
});
export type ApproveMigrationRequest = z.infer<typeof ApproveMigrationRequestSchema>;

export const ApproveMigrationResponseSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    nonce: NonceSchema,
    decision: z.literal("allow"),
    ticks: MigrationTicksSchema,
    next_doc: z.string().min(2),
    sig: GrantSignatureSchema,
    dwell_ms: z.int().min(0).optional(),
  }),
  z.strictObject({ nonce: NonceSchema, decision: z.literal("deny") }),
]);
export type ApproveMigrationResponse = z.infer<typeof ApproveMigrationResponseSchema>;

export function parseApproveMigrationResponse(
  stdout: string,
  nonce: string,
): ApproveMigrationResponse {
  const deny = { nonce, decision: "deny" } as const;
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length !== 1) return deny;
  let raw: unknown;
  try {
    raw = JSON.parse(lines[0]!);
  } catch {
    return deny;
  }
  const r = ApproveMigrationResponseSchema.safeParse(raw);
  if (!r.success || r.data.nonce !== nonce) return deny;
  return r.data;
}


export const MIGRATION_PERSON_STATUSES = [
  "confirmed",
  "waiting",
  "unticked",
  "not_offerable",
] as const;
export const MIGRATION_PERSON_REASONS = [
  "added_without_window",
  "left_unticked",
  "not_now",
] as const;
export const MIGRATION_OWNER_ROW_STATES = ["on", "off", "pending"] as const;
export const MIGRATION_FOLDER_REASONS = [
  "several_ais",
  "no_ai",
  "members_unknown",
  "other_ai_member",
] as const;
export const MIGRATION_TOOL_APPS = ["claude_code", "codex", "antigravity", "other"] as const;
export const MIGRATION_TOOL_RESULTS = ["updated", "failed", "starts_something_else"] as const;
export const MIGRATION_STEPS = [
  "preflight",
  "backup",
  "server_fence",
  "proposal",
  "retire_list",
  "approver_key",
  "tool_entries",
  "login_service",
  "config_rows",
  "session_claims",
  "folders",
  "switch_on",
  "clean_up",
] as const;
export const MIGRATION_OLDER_CHANGES = [
  "list_changed",
  "tool_entry_rewritten",
  "service_rewritten",
  "config_saved",
] as const;
export const MIGRATION_WINDOW_STATES = ["not_shown", "pending", "allowed", "not_now"] as const;

const LabelSchema = z
  .string()
  .min(1)
  .max(MIGRATION_LIMITS.label_max)
  .refine((s) => !s.includes("/") && !s.includes("\\"), "a name, not a path");
const list = <T extends z.ZodType>(item: T) => z.array(item).max(MIGRATION_LIMITS.review_items_max);

function reviewShapes(strict: boolean) {
  const obj = strict ? z.strictObject : z.object;
  const en = <const T extends readonly [string, ...string[]]>(v: T) =>
    strict ? z.enum(v) : tolerantEnum(v);
  const items = <T extends z.ZodType>(item: T) =>
    strict
      ? list(item)
      : z
          .array(z.unknown())
          .max(MIGRATION_LIMITS.review_items_max)
          .transform((xs) =>
            xs.flatMap((x) => {
              const r = item.safeParse(x);
              return r.success ? [r.data as z.output<T>] : [];
            }),
          );
  return obj({
    generation: z.int().min(1),
    window: en(MIGRATION_WINDOW_STATES),
    people: items(
      obj({
        actor_id: IdSchema,
        status: en(MIGRATION_PERSON_STATUSES),
        reason: en(MIGRATION_PERSON_REASONS).optional(),
      }),
    ),
    owner_rows: obj({
      owner_session: en(MIGRATION_OWNER_ROW_STATES),
      owner_unconfined: en(MIGRATION_OWNER_ROW_STATES),
    }),
    folders_set_aside: items(
      obj({
        conversation_id: IdSchema.optional(),
        label: LabelSchema,
        reason: en(MIGRATION_FOLDER_REASONS),
      }),
    ),
    tool_entries: items(
      obj({
        app: en(MIGRATION_TOOL_APPS),
        result: en(MIGRATION_TOOL_RESULTS),
        failed_starts: z.int().min(0).max(1000).optional(),
      }),
    ),
    old_version_running: items(obj({ project_label: LabelSchema, since: TimestampSchema })),
    approval_key_renewed: z.boolean(),
    second_ai_notice: z.boolean(),
    failed_steps: items(obj({ step: en(MIGRATION_STEPS), attempts: z.int().min(1).max(1000) })),
    older_version_changes: items(
      obj({ change: en(MIGRATION_OLDER_CHANGES), found_at: TimestampSchema }),
    ),
    done: z.boolean(),
  });
}

export const MigrationReviewSchema = reviewShapes(true);
export type MigrationReview = z.infer<typeof MigrationReviewSchema>;
export const MigrationReviewViewSchema = reviewShapes(false);
export type MigrationReviewView = z.infer<typeof MigrationReviewViewSchema>;


export const ClientVersionSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);

export function compareClientVersions(a: string, b: string): number {
  const x = ClientVersionSchema.parse(a).split(".").map(Number);
  const y = ClientVersionSchema.parse(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

export const VERSION_FLOOR_DOMAIN = "baoboo-version-floor" as const;
export function versionFloorSigningInput(p: {
  device_id: string;
  version: string;
  signed_at: string;
}): string {
  return `${VERSION_FLOOR_DOMAIN}/v1\ndevice=${p.device_id}\nversion=${p.version}\nat=${p.signed_at}`;
}

export const VERSION_FLOOR_MAX_SKEW_MS = 5 * 60_000;

export const PutVersionFloorRequestSchema = z.strictObject({
  v: RequestVersion,
  device_id: IdSchema,
  version: ClientVersionSchema,
  signed_at: TimestampSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{85}[AQgw]$/),
});
export type PutVersionFloorRequest = z.infer<typeof PutVersionFloorRequestSchema>;

export const VersionFloorResponseSchema = responseObject({
  device_id: IdSchema,
  highest_client_version: ClientVersionSchema,
});

export const MinimumDeviceVersionResponseSchema = responseObject({
  device_id: IdSchema,
  minimum_version: ClientVersionSchema,
});

export const DeviceFloorRaisedEventSchema = z.strictObject({
  device_id: IdSchema,
  version: ClientVersionSchema,
});

export const ClientTooOldDetailsSchema = z.object({
  reason: z.literal("client_too_old"),
  minimum_version: ClientVersionSchema,
});

export const MIGRATION_DEVICE_ROUTES = {
  version_floor_get: {
    method: "GET",
    path: "/v1/agents/devices/self/version-floor",
    auth: "agent",
    idempotent: "natural",
    section: "A4.17",
    note: "The current CLI floor for the calling device. Does not record any version.",
    responses: { 200: MinimumDeviceVersionResponseSchema },
  },
  version_floor_put: {
    method: "PUT",
    path: "/v1/agents/devices/self/version-floor",
    auth: "agent",
    idempotent: "natural",
    section: "A4.12",
    note: "The calling device only (`device_id` must be the token's device); the signature must verify under that device's confirmed key and `signed_at` be within 5 minutes. Raises `highest_client_version`, never lowers it; publishes the raise so every gateway closes that device's older sockets.",
    body: PutVersionFloorRequestSchema,
    responses: { 200: VersionFloorResponseSchema },
    errors: ["forbidden", "validation_failed"],
  },
} as const;


export const LEGACY_CUTOFF_RULE = "legacy_cutoff" as const;
export const LEGACY_CUTOFF_MIN_VERSION = "0.3.0" as const;

export function legacyCutoffText(names: { owner: string; ai: string }): string {
  return `${names.owner}'s computer needs a Baoboo update before you can use ${names.ai}.`;
}
export const LEGACY_CUTOFF_TEXT =
  "The owner's computer needs a Baoboo update before this AI can answer other people." as const;
