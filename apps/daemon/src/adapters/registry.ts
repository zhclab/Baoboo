// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import type { Config } from "../core/config.js";
import { PRESETS, parseSpec, withBind } from "./presets/index.js";
import { RESERVED_ADAPTER_NAMES, type AdapterSpec, type AdapterSpecInput } from "./spec.js";

export interface RegistryEntry {
  spec: AdapterSpec;
  source: "preset" | "config";
}

export function isReservedName(name: string): boolean {
  return (RESERVED_ADAPTER_NAMES as readonly string[]).includes(name);
}

export function loadUserAdapters(cfg: Pick<Config, "adapters">): {
  specs: AdapterSpec[];
  problems: string[];
} {
  const specs: AdapterSpec[] = [];
  const problems: string[] = [];
  for (const [name, raw] of Object.entries(cfg.adapters ?? {})) {
    try {
      if (isReservedName(name))
        throw new Error(
          `"${name}" is a built-in name, so your own adapter can't use it. Rename it in config.yaml`,
        );
      const { extends: base, ...rest } = raw as { extends?: string } & Record<string, unknown>;
      let start: Record<string, unknown> = {};
      if (base) {
        const p = PRESETS.find((x) => x.name === base);
        if (!p)
          throw new Error(
            `it builds on "${base}", a name Baoboo doesn't recognise. To see the names it knows, run: baoboo adapters list`,
          );
        start = p as unknown as Record<string, unknown>;
      }
      const merged = { ...start, ...rest, name } as AdapterSpecInput;
      specs.push({ ...parseSpec(base ? merged : withBind(merged)), verification: "unknown" });
    } catch (e) {
      const why =
        e instanceof z.ZodError
          ? e.issues
              .map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`)
              .join("; ")
          : e instanceof Error
            ? e.message.split("\n")[0]
            : String(e);
      problems.push(`adapter "${name}": ${why}`);
    }
  }
  return { specs, problems };
}

export function listAdapters(cfg: Pick<Config, "adapters">): RegistryEntry[] {
  const user = loadUserAdapters(cfg).specs;
  const names = new Set(user.map((s) => s.name));
  return [
    ...PRESETS.filter((p) => !names.has(p.name)).map((spec) => ({
      spec,
      source: "preset" as const,
    })),
    ...user.map((spec) => ({ spec, source: "config" as const })),
  ];
}

export function getAdapter(name: string, cfg: Pick<Config, "adapters">): RegistryEntry | undefined {
  return listAdapters(cfg).find((e) => e.spec.name === name);
}
