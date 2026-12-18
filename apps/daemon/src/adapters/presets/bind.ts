// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { SessionBind } from "../spec.js";

type Bind = Partial<SessionBind> & { resume_closed?: SessionBind["resume_closed"] };

export const BIND: Record<string, Bind> = {
  claude: {
    inject_live: {
      mechanism: "claude-inbox-socket",
      level: "verified",
      notes:
        "/tmp/cc-socks/<pid>.sock, v2.1.224+; terminal, desktop Code tab and -p stream-json all tested",
    },
    resume_closed: { supported: true, level: "verified" },
    detect_open: { mechanism: "claude-sessions-registry", level: "verified" },
    native_session_id_env: [
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_MESSAGING_TOKEN",
    ],
  },
  codex: {
    inject_live: {
      mechanism: "codex-queue",
      level: "verified",
      notes:
        "`codex queue --thread <id> --message ... < /dev/null`; 0.160 --remote TUI and 0.167.1 default TUI",
    },
    resume_closed: { supported: true, level: "verified" },
    detect_open: { mechanism: "codex-daemon-loaded-threads", level: "documented" },
    native_session_id_env: ["CODEX_THREAD_ID"],
  },
  opencode: {
    inject_live: {
      mechanism: "opencode-http",
      level: "verified",
      notes:
        "TUI started with --port; POST /session/:id/message; transport verified, model reply not verified; GET /session lists ALL projects: filter by directory",
    },
    resume_closed: { supported: true, level: "documented" },
    detect_open: { mechanism: "process-with-port", level: "documented" },
    export_context: { argv: ["opencode", "export", "{session_id}"], level: "verified" },
  },
  openclaw: {
    inject_live: {
      mechanism: "openclaw-gateway",
      level: "documented",
      notes: "`openclaw agent --session-id <id> --message` through the Gateway; not verified",
    },
    resume_closed: { supported: true, level: "documented" },
  },
  agy: {
    resume_closed: { supported: true, level: "verified" },
    detect_open: { mechanism: "process-scan", level: "unknown" },
    export_context: undefined,
  },
  gemini: {
    resume_closed: { supported: true, level: "documented" },
    detect_open: { mechanism: "process-scan", level: "unknown" },
  },
  kimi: {
    resume_closed: { supported: true, level: "documented" },
    export_context: { argv: ["kimi", "export", "{session_id}"], level: "documented" },
  },
  cursor: { resume_closed: { supported: true, level: "documented" } },
  goose: { resume_closed: { supported: true, level: "documented" } },
  zcode: { resume_closed: { supported: true, level: "documented" } },
  qwen: { resume_closed: { supported: true, level: "documented" } },
  copilot: { resume_closed: { supported: true, level: "documented" } },
  hermes: { resume_closed: { supported: true, level: "documented" } },
  grok: { resume_closed: { supported: true, level: "documented" } },
};

export function bindFor(name: string): Bind {
  return (
    BIND[name] ??
    BIND[name.replace(/-acp$/, "")] ??
    (name.startsWith("claude-") ? BIND.claude! : {})
  );
}
