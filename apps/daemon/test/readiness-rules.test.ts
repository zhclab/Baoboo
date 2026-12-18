// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handOffReadiness } from "../src/commands/run.js";
import { headlessProbe } from "../src/core/readiness.js";
import { Store } from "../src/core/store.js";
import type { AgentConfig } from "../src/core/config.js";
import {
  BUILTIN_HOST_RULES,
  claudeVersionMeasured,
  type HostRules,
} from "../src/session-bind/host-rules.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const fakeClaude = (version: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-v22-"));
  dirs.push(dir);
  const bin = path.join(dir, "claude");
  fs.writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi\nexit 1\n`,
    {
      mode: 0o755,
    },
  );
  return bin;
};
const withVersion = (r: HostRules, v: string): HostRules => ({
  ...r,
  hosts: {
    ...r.hosts,
    "claude-code": {
      registry: [...r.hosts["claude-code"].registry, v],
      transcript: [...r.hosts["claude-code"].transcript, v],
      stream: [...r.hosts["claude-code"].stream, v],
    },
  },
});
const without = (r: HostRules, v: string): HostRules => ({
  ...r,
  hosts: {
    ...r.hosts,
    "claude-code": {
      registry: r.hosts["claude-code"].registry.filter((x) => x !== v),
      transcript: r.hosts["claude-code"].transcript.filter((x) => x !== v),
      stream: r.hosts["claude-code"].stream.filter((x) => x !== v),
    },
  },
});
const shipped = BUILTIN_HOST_RULES.hosts["claude-code"].registry[0]!;

const probeOf = (
  get: () => readonly string[],
  version: string,
  counter?: { n: number },
  now?: () => number,
) =>
  headlessProbe({
    kind: "claude",
    bin: () => "/bin/claude",
    version: async () => {
      if (counter) counter.n++;
      return `${version} (Claude Code)`;
    },
    measured: get,
    signedIn: () => "yes",
    ...(now ? { now } : {}),
  });

describe("headlessProbe reads the admitted list on every call", () => {
  it("a version a signed file adds reads ok on the next call (no 10-minute wait)", async () => {
    let list: string[] = ["2.1.325"];
    const probe = probeOf(() => list, "2.1.999");
    expect(await probe()).toBe("unchecked_version");
    list = ["2.1.325", "2.1.999"];
    expect(await probe()).toBe("ok");
  });
  it("a version a signed file removes stops reading ok on the next call", async () => {
    let list: string[] = ["2.1.325"];
    const probe = probeOf(() => list, "2.1.325");
    expect(await probe()).toBe("ok");
    list = [];
    expect(await probe()).toBe("unchecked_version");
  });
  it("the 10-minute cache keeps the program's read, not the verdict", async () => {
    let list: string[] = [];
    const c = { n: 0 };
    let t = 0;
    const probe = probeOf(
      () => list,
      "2.1.999",
      c,
      () => t,
    );
    expect(await probe()).toBe("unchecked_version");
    list = ["2.1.999"];
    t += 60_000;
    expect(await probe()).toBe("ok");
    expect(c.n).toBe(1);
    t += 11 * 60_000;
    await probe();
    expect(c.n).toBe(2);
  });
  it("a table that cannot be read is unknown, never unchecked", async () => {
    const probe = probeOf(() => {
      throw new Error("unreadable");
    }, "2.1.325");
    expect(await probe()).toBe("unknown");
  });
});

describe("handOffReadiness takes its table from the rules in force", () => {
  const readiness = async (bin: string, rules: () => HostRules) => {
    const store = new Store(":memory:");
    try {
      return (
        await handOffReadiness(
          { driver: "claude-code", cli_bin: bin } as AgentConfig,
          { PATH: process.env.PATH ?? "" },
          true,
          false,
          undefined,
          store,
          undefined,
          rules,
        )()
      ).headless;
    } finally {
      store.close();
    }
  };
  it("added by an update: not unchecked_version; removed by an update: unchecked_version", async () => {
    let rules = BUILTIN_HOST_RULES;
    const added = fakeClaude("2.1.999");
    expect(await readiness(added, () => rules)).toBe("unchecked_version");
    rules = withVersion(BUILTIN_HOST_RULES, "2.1.999");
    expect(await readiness(added, () => rules)).not.toBe("unchecked_version");
    const shippedBin = fakeClaude(shipped);
    expect(await readiness(shippedBin, () => rules)).not.toBe("unchecked_version");
    rules = without(rules, shipped);
    expect(await readiness(shippedBin, () => rules)).toBe("unchecked_version");
  });
  it("a version listed under one format rule only is not admitted, as the doctor says", async () => {
    const one: HostRules = {
      ...BUILTIN_HOST_RULES,
      hosts: {
        ...BUILTIN_HOST_RULES.hosts,
        "claude-code": { registry: ["2.1.998"], transcript: [], stream: [] },
      },
    };
    expect(claudeVersionMeasured(one, "2.1.998")).toBe(false);
    expect(await readiness(fakeClaude("2.1.998"), () => one)).toBe("unchecked_version");
  });
});
