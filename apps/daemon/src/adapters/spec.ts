// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

const Scalar = z.union([z.string(), z.number(), z.boolean()]);

export const ExtractSchema = z
  .object({
    from: z.enum(["stdout", "stderr", "file"]).default("stdout"),
    file: z.string().optional(),
    kind: z.enum(["json", "jsonl", "regex"]),
    path: z.string().optional(),
    match: z.record(z.string(), Scalar).optional(),
    regex: z.string().optional(),
    group: z.number().int().min(0).default(1),
    pick: z.enum(["first", "last", "sum"]).default("last"),
  })
  .superRefine((e, ctx) => {
    if (e.kind !== "regex" && !e.path)
      ctx.addIssue({ code: "custom", message: "path is required" });
    if (e.kind === "regex" && !e.regex)
      ctx.addIssue({ code: "custom", message: "regex is required" });
    if (e.from === "file" && !e.file) ctx.addIssue({ code: "custom", message: "file is required" });
  });
export type Extract = z.infer<typeof ExtractSchema>;

export const ArgItemSchema = z.union([
  z.string(),
  z.object({ when: z.string(), args: z.array(z.string()) }),
  z.object({ each: z.literal("add_dirs"), args: z.array(z.string()) }),
]);
export type ArgItem = z.infer<typeof ArgItemSchema>;

export const McpAttachSchema = z
  .object({
    mode: z.enum(["flag", "env", "config_file", "acp", "none"]),
    args: z.array(ArgItemSchema).default([]),
    env: z.record(z.string(), z.string()).default({}),
    file: z
      .object({
        path: z.string(),
        format: z.enum(["json", "toml", "yaml"]).default("json"),
        content: z.record(z.string(), z.unknown()),
      })
      .optional(),
  })
  .superRefine((m, ctx) => {
    if (m.mode === "flag" && m.args.length === 0)
      ctx.addIssue({ code: "custom", message: "mcp.mode flag needs args" });
    if (m.mode === "env" && Object.keys(m.env).length === 0)
      ctx.addIssue({ code: "custom", message: "mcp.mode env needs env" });
    if (m.mode === "config_file" && !m.file)
      ctx.addIssue({ code: "custom", message: "mcp.mode config_file needs file" });
  });
export type McpAttach = z.infer<typeof McpAttachSchema>;

export const OutputSchema = z.object({
  format: z.enum(["text", "json", "jsonl", "none"]).default("none"),
  session_id: ExtractSchema.optional(),
  usage: z
    .object({
      input_tokens: ExtractSchema.optional(),
      output_tokens: ExtractSchema.optional(),
      cached_input_tokens: ExtractSchema.optional(),
      reasoning_tokens: ExtractSchema.optional(),
      cost_usd: ExtractSchema.optional(),
    })
    .optional(),
  status: z.object({ extract: ExtractSchema, ok: z.array(Scalar) }).optional(),
  error_message: ExtractSchema.optional(),
});
export type OutputRules = z.infer<typeof OutputSchema>;

export const PoliciesSchema = z.object({
  allow: z
    .object({
      args: z.array(ArgItemSchema).default([]),
      env: z.record(z.string(), z.string()).default({}),
    })
    .optional(),
  readonly: z
    .object({
      args: z.array(ArgItemSchema).default([]),
      env: z.record(z.string(), z.string()).default({}),
    })
    .optional(),
  confirm: z
    .object({
      via: z.enum(["approve_tool", "acp_permission"]),
      args: z.array(ArgItemSchema).default([]),
      env: z.record(z.string(), z.string()).default({}),
    })
    .optional(),
});
export type Policies = z.infer<typeof PoliciesSchema>;

export const SandboxSchema = z.object({
  strategy: z.enum(["outer", "own", "none"]).default("outer"),
  own_args: z.array(ArgItemSchema).default([]),
});

export const VERIFICATION_LEVELS = [
  "verified-real-run",
  "verified-stand-in",
  "docs-only",
  "unknown",
] as const;

const Level = z.enum(["verified", "documented", "unknown"]);

export const SessionBindSchema = z.object({
  inject_live: z
    .object({ mechanism: z.string(), level: Level, notes: z.string().optional() })
    .optional(),
  resume_closed: z
    .object({ supported: z.boolean(), level: Level })
    .default({ supported: false, level: "unknown" }),
  detect_open: z.object({ mechanism: z.string(), level: Level }).optional(),
  native_session_id_env: z.array(z.string()).default([]),
  export_context: z.object({ argv: z.array(z.string()), level: Level }).optional(),
});
export type SessionBind = z.infer<typeof SessionBindSchema>;

export const AdapterSpecSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    title: z.string().optional(),
    transport: z.enum(["cli", "acp"]).default("cli"),
    verification: z.enum(VERIFICATION_LEVELS).default("docs-only"),
    notes: z.string().optional(),
    bin: z.string(),
    base_args: z.array(ArgItemSchema).default([]),
    first_args: z.array(ArgItemSchema).default([]),
    resume_args: z.array(ArgItemSchema).optional(),
    tail_args: z.array(ArgItemSchema).default([]),
    acp_args: z.array(z.string()).default([]),
    acp_auth_method: z.string().optional(),
    prompt: z.object({ delivery: z.enum(["stdin", "file", "arg"]) }).default({ delivery: "stdin" }),
    session: z.object({ mode: z.enum(["agent_reported", "client_generated", "none"]) }).default({
      mode: "agent_reported",
    }),
    missing_session_regex: z.string().optional(),
    mcp: McpAttachSchema,
    output: OutputSchema.default({ format: "none" }),
    policies: PoliciesSchema.default({ allow: { args: [], env: {} } }),
    sandbox: SandboxSchema.default({ strategy: "outer", own_args: [] }),
    env: z
      .object({
        allow: z.array(z.string()).default([]),
        set: z.record(z.string(), z.string()).default({}),
        drop: z.array(z.string()).default([]),
      })
      .default({ allow: [], set: {}, drop: [] }),
    state_dirs: z.array(z.string()).default([]),
    read_dirs: z.array(z.string()).default([]),
    opt_in_read_dirs: z
      .array(z.object({ path: z.string(), failure_regex: z.string(), reason: z.string() }))
      .default([]),
    seed: z
      .array(
        z.object({
          from: z.string(),
          to: z.string(),
          link_children: z.boolean().default(false),
          exclude: z.array(z.string()).default([]),
          create: z.boolean().default(false),
        }),
      )
      .default([]),
    sign_in: z.object({ prompt_regex: z.string() }).optional(),
    kill_grace_ms: z.number().int().positive().optional(),
    session_bind: SessionBindSchema.default({
      resume_closed: { supported: false, level: "unknown" },
      native_session_id_env: [],
    }),
  })
  .superRefine((s, ctx) => {
    if (s.transport === "acp" && s.acp_args.length === 0 && s.name !== "acp-fixture")
      ctx.addIssue({ code: "custom", message: "transport acp needs acp_args" });
    if (s.transport === "cli" && s.mcp.mode === "acp")
      ctx.addIssue({ code: "custom", message: "mcp.mode acp needs transport acp" });
    if (s.transport === "cli" && s.session.mode === "client_generated" && !s.first_args.length)
      ctx.addIssue({ code: "custom", message: "client_generated sessions need first_args" });
    if (s.policies.confirm?.via === "acp_permission" && s.transport !== "acp")
      ctx.addIssue({ code: "custom", message: "confirm via acp_permission needs transport acp" });
  });
export type AdapterSpec = z.infer<typeof AdapterSpecSchema>;
export type AdapterSpecInput = z.input<typeof AdapterSpecSchema>;

export const RESERVED_ADAPTER_NAMES = ["claude", "codex"] as const;
