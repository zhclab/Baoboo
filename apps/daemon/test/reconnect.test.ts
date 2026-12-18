// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { SETUP_BY_TOKEN } from "@baoboo/protocol";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { NEEDS_WINDOW } from "../src/commands/ai.js";
import { aiDataCheck } from "../src/commands/doctor.js";
import { FRESH_SETUP_COMMAND } from "../src/commands/pair.js";
import { fatalLine } from "../src/commands/run.js";
import { describeAi } from "../src/commands/status-background.js";
import { cliErrorText } from "../src/core/cli-error.js";
import { DeviceKeyError, lostKeyStep } from "../src/core/keys.js";
import { PROPOSAL_SENTENCES } from "../src/core/migrate/steps/proposal.js";
import { OWNER_CONFLICT_NOTICE, OWNER_UNKNOWN_NOTICE } from "../src/core/owner-pin.js";

const HANDLE = "87654321";
const NEW_AI_WAYS = /baoboo ai add|setup --add|pair (it|this AI) (again|to)|add it again/;
const agent = { handle: HANDLE, device_id: "d", actor_id: "a" } as never;
const coded = (code: string) =>
  cliErrorText(
    new ApiError({ code, message: "x", retryable: false, status: 401, fromServer: true } as never),
  );

const lines: [string, () => string][] = [
  ["device_revoked", () => coded("device_revoked")],
  ["unauthenticated", () => coded("unauthenticated")],
  ["close 4403", () => fatalLine({ code: 4403, reason: "revoked" })],
  ["fresh setup command", () => FRESH_SETUP_COMMAND],
  ["lost key", () => lostKeyStep(HANDLE)],
  ["doctor lost key", () => aiDataCheck(agent, new DeviceKeyError("x", "missing")).fix!],
  ["status ended", () => describeAi({ actual: "failed", reason: "ended" } as never)],
  ["owner conflict", () => OWNER_CONFLICT_NOTICE],
  ["owner unknown", () => OWNER_UNKNOWN_NOTICE],
  ["proposal without an owner", () => PROPOSAL_SENTENCES.noOwner("8765 4321")],
  ["ai set/start refused", () => NEEDS_WINDOW],
  ["setup attempt timed out", () => SETUP_BY_TOKEN.notConfirmed],
];

describe("the way back for an AI that exists", () => {
  it.each(lines)(
    "%s names Connect another computer, never a way that makes a new AI",
    (_n, say) => {
      const text = say();
      expect(text).toMatch(
        /Settings, (then )?Connect another computer|under Settings.*Connect another computer/s,
      );
      expect(text).not.toMatch(NEW_AI_WAYS);
      expect(text).not.toMatch(/Connect (option|if offered)|offers Connect|Contact support/i);
    },
  );

  it("no other sentence in the program still sends an existing AI the new-AI way", () => {
    const src = path.join(import.meta.dirname, "../src");
    const bad = (fs.readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts"))
      .flatMap((f) =>
        fs
          .readFileSync(path.join(src, f), "utf8")
          .split("\n")
          .map((l, i) => [`${f}:${i + 1}`, l.trim()] as const)
          .filter(([, l]) => !/^(\/\/|\*|\/\*)/.test(l))
          .filter(([, l]) =>
            /add it again|pair (it|this AI) again with|pair it again:|to pair it again|will have to pair again|`baoboo ai add\\` \(it runs|Connect if offered|Contact support/.test(
              l,
            ),
          )
          .map(([at, l]) => `${at} ${l.slice(0, 120)}`),
      );
    expect(bad.filter((b) => !b.startsWith("session-bind/dispatcher.ts"))).toEqual([]);
  });

  it("a Linux owner is told the setup-key way", () => {
    expect(coded("device_revoked")).toMatch(
      /On Linux, choose Use a setup code instead there and follow the steps it shows\./,
    );
  });
});
