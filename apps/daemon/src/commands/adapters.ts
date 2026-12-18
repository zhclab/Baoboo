// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import YAML from "yaml";
import { ConfigStore } from "../core/config.js";
import { getAdapter, listAdapters, loadUserAdapters } from "../adapters/registry.js";
import { formatReport, selfTest } from "../adapters/self-test.js";
import { buildArgv } from "../adapters/argv.js";
import { decideAdapterPolicy } from "../adapters/policy.js";
import type { AdapterSpec } from "../adapters/spec.js";
import { supportLabel } from "../adapters/support.js";
import type { Flags } from "../adapters/template.js";

const tiers = (s: AdapterSpec): string => `tier ${s.transport === "acp" ? 3 : 2}`;
const policies = (s: AdapterSpec): string =>
  ["allow", "readonly", "confirm"]
    .filter((p) => (s.policies as Record<string, unknown>)[p])
    .join(",") || "-";

export async function adaptersCommand(o: {
  home: string;
  sub: string | undefined;
  name?: string;
  model?: string;
  out?: (l: string) => void;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const cfg = new ConfigStore(o.home).load();
  switch (o.sub) {
    case "list": {
      const rows = listAdapters(cfg);
      const w = Math.max(...rows.map((r) => r.spec.name.length)) + 2;
      out(
        `${"NAME".padEnd(w)}${"TIER".padEnd(8)}${"LEVEL".padEnd(30)}${"POLICIES".padEnd(24)}SOURCE`,
      );
      for (const r of rows)
        out(
          `${r.spec.name.padEnd(w)}${tiers(r.spec).padEnd(8)}${supportLabel(r.spec.name).padEnd(30)}${policies(r.spec).padEnd(24)}${r.source}`,
        );
      for (const p of loadUserAdapters(cfg).problems) out(`problem: ${p}`);
      out(
        "Built in, not listed here: Claude Code (supported) and Codex (for your own use only; answering friends is coming soon).",
      );
      out("Level: only apps Baoboo has checked with a real run are supported in this release.");
      return 0;
    }
    case "show": {
      if (!o.name) throw new Error("usage: baoboo adapters show <name>");
      const e = getAdapter(o.name, cfg);
      if (!e)
        throw new Error(
          `Baoboo does not know an adapter called "${o.name}". To see the ones it knows, run:\n  baoboo adapters list`,
        );
      out(YAML.stringify(e.spec).trimEnd());
      const flags: Flags = {
        first: true,
        resume: false,
        confined: true,
        policy: "allow",
        model: false,
        mcp_config: false,
        add_dirs: [],
      };
      const d = decideAdapterPolicy({
        spec: e.spec,
        confine: true,
        requested: "allow",
        avail: { platform: "darwin", seatbelt: true, bwrap: false },
      });
      if (!d.refuse) {
        try {
          const argv = buildArgv(
            e.spec,
            {
              prompt: "<prompt>",
              prompt_file: "<prompt_file>",
              session_id: "<session_id>",
              workdir: "<workdir>",
              session_dir: "<session_dir>",
              run_dir: "<run_dir>",
              managed_home: "<managed_home>",
              mcp_url: "<mcp_url>",
              mcp_token: "<mcp_token>",
              mcp_config: "<mcp_config>",
              approve_tool: "<approve_tool>",
            },
            flags,
            d,
          );
          out(
            `\n# Example first command on macOS, with placeholder values: ${e.spec.bin} ${argv.join(" ")}`,
          );
        } catch (err) {
          out(
            `\n# Could not show that command: ${err instanceof Error ? err.message : String(err)}. Check the adapter's settings above, then run this again:\n  baoboo adapters show ${o.name}`,
          );
        }
      }
      return 0;
    }
    case "test": {
      if (!o.name) throw new Error("usage: baoboo adapters test <name> [--model <id>]");
      const e = getAdapter(o.name, cfg);
      if (!e)
        throw new Error(
          `Baoboo does not know an adapter called "${o.name}". To see the ones it knows, run:\n  baoboo adapters list`,
        );
      out(`Testing ${o.name} with one or two short questions (a few model calls)...`);
      const r = await selfTest(e.spec, { model: o.model });
      out(formatReport(r));
      const bad = Object.values(r.caps).includes("failed");
      return bad ? 1 : 0;
    }
    default:
      throw new Error("usage: baoboo adapters list | show <name> | test <name> [--model <id>]");
  }
}
