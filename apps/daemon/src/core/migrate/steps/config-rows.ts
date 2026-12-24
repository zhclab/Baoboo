// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { formatBaobooId } from "@baoboo/protocol";
import {
  AgentConfigSchema,
  agentHost,
  ConfigSchema,
  ConfigStore,
  type AgentConfig,
} from "../../config.js";
import { withFileLockAsync } from "../../lock.js";
import type { MigrationStep, StepContext } from "../runner.js";
import { fsyncFileAndDir } from "./common.js";

export const configRowsReady = (shape: object = AgentConfigSchema.shape): boolean =>
  "host" in shape && "desired" in shape;

type RawRow = Record<string, unknown>;

function rawRows(file: string): { doc: YAML.Document; rows: RawRow[] } | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const doc = YAML.parseDocument(text);
  if (doc.errors.length) throw new Error(`config.yaml cannot be read (${doc.errors[0]!.message})`);
  const js = (doc.toJS() ?? {}) as { agents?: unknown };
  const rows = Array.isArray(js.agents) ? (js.agents as RawRow[]) : [];
  return { doc, rows };
}

const desiredOk = (r: RawRow): boolean =>
  r.desired === "running" || r.desired === "stopped" || r.desired === "away";

const hostOk = (h: unknown): h is string =>
  typeof h === "string" && AgentConfigSchema.shape.host.safeParse(h).success;

function derived(a: AgentConfig): { host: string; ok: boolean } {
  const host = agentHost(a);
  return { host, ok: hostOk(host) };
}

const tagOf = (a: AgentConfig, host: string): string => `${a.device_id}#${host}`;

const DataSchema = z.object({ unwritable: z.array(z.string()) }).loose();
const dataOf = (ctx: StepContext): string[] => {
  const r = DataSchema.safeParse(ctx.data());
  return r.success ? r.data.unwritable : [];
};

function rowsComplete(ctx: StepContext): boolean {
  return rowsIn(ctx.home, dataOf(ctx));
}

export const configRowsSettled = (home: string): boolean => rowsIn(home, undefined);

function rowsIn(home: string, said: readonly string[] | undefined): boolean {
  const cs = new ConfigStore(home);
  const r = rawRows(cs.paths.config);
  if (!r) return true;
  const agents = cs.load().agents;
  return r.rows.every((row, i) => {
    if (!desiredOk(row)) return false;
    if (hostOk(row.host)) return true;
    const a = agents[i];
    if (!a || a.device_id !== row.device_id) return false;
    const d = derived(a);
    return !d.ok && (said === undefined || said.includes(tagOf(a, d.host)));
  });
}

export function configRowsStep(): MigrationStep {
  return {
    id: "config-rows",
    thing: "your AIs' settings",
    needs: ["backup"],
    verify: (ctx) => rowsComplete(ctx),
    run: async (ctx) => {
      const cs = new ConfigStore(ctx.home);
      const said = dataOf(ctx);
      const unwritable: Array<{ a: AgentConfig; host: string }> = [];
      await withFileLockAsync(
        path.join(ctx.home, "config.lock"),
        () => {
          const r = rawRows(cs.paths.config);
          if (!r) return;
          const agents = cs.load().agents;
          let changed = false;
          r.rows.forEach((row, i) => {
            const a = agents[i];
            if (!a || a.device_id !== row.device_id)
              throw new Error("config.yaml changed while it was read");
            if (!hostOk(row.host)) {
              const d = derived(a);
              if (d.ok) {
                r.doc.setIn(["agents", i, "host"], d.host);
                changed = true;
              } else unwritable.push({ a, host: d.host });
            }
            if (!desiredOk(row)) {
              r.doc.setIn(["agents", i, "desired"], "running");
              changed = true;
            }
          });
          if (!changed) return;
          const text = r.doc.toString();
          const back = ConfigSchema.safeParse(YAML.parse(text) ?? {});
          if (!back.success)
            throw new Error(`Baoboo's settings couldn't be updated safely, so nothing was changed`);
          const tmp = `${cs.paths.config}.${process.pid}.mig`;
          const fd = fs.openSync(tmp, "w", 0o600);
          try {
            fs.writeFileSync(fd, text);
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
          fs.renameSync(tmp, cs.paths.config);
          fsyncFileAndDir(cs.paths.config);
        },
        5000,
      );
      for (const { a, host } of unwritable) {
        const tag = tagOf(a, host);
        if (said.includes(tag)) continue;
        ctx.review(
          "config_host",
          `Baoboo couldn't note in its settings which app ${a.handle ? formatBaobooId(a.handle) : a.actor_id} runs in (${host.slice(0, 80)}). That AI keeps working as before.`,
        );
        said.push(tag);
        ctx.saveData({ unwritable: said });
      }
    },
  };
}
