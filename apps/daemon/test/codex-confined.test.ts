// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { engineHelloCapabilities } from "../src/ask-rule/computer.js";
import { DEFAULT_CAPABILITIES } from "../src/core/realtime.js";
import {
  codexAskRunConfined,
  codexTaskArgs,
  codexTaskEnv,
  type CodexEnvInput,
  type CodexTaskArgs,
} from "../src/tasks/codex-task.js";

const ON = { BAOBOO_ASK_RULE: "1" } as NodeJS.ProcessEnv;
const OFF = {} as NodeJS.ProcessEnv;

describe("the confined Ask capability covers the Codex launcher", () => {
  it("this program's own Codex Ask launcher is confined", () => {
    expect(codexAskRunConfined()).toBe(true);
  });

  it("a Codex launcher that widens the profile, adds a server or a flag, or passes a key on, is not", () => {
    const add =
      (...extra: string[]) =>
      (a: CodexTaskArgs) => {
        const argv = codexTaskArgs(a);
        return [...argv.slice(0, -1), ...extra, "-"];
      };
    expect(codexAskRunConfined(add("--sandbox", "danger-full-access"))).toBe(false);
    expect(codexAskRunConfined(add("--dangerously-bypass-approvals-and-sandbox"))).toBe(false);
    expect(codexAskRunConfined(add("--add-dir", "/"))).toBe(false);
    expect(codexAskRunConfined(add("-c", 'mcp_servers.x.url="http://127.0.0.1:1"'))).toBe(false);
    expect(
      codexAskRunConfined((a) =>
        codexTaskArgs(a).map((x) => x.replace('"."="read"', '"."="write"')),
      ),
    ).toBe(false);
    expect(
      codexAskRunConfined((a) => codexTaskArgs(a).filter((x) => x !== "--ignore-user-config")),
    ).toBe(false);
    for (const key of [
      "BAOBOO_TOKEN",
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "GITHUB_TOKEN",
      "SSH_AUTH_SOCK",
    ])
      expect(
        codexAskRunConfined(codexTaskArgs, (i: CodexEnvInput) => ({
          ...codexTaskEnv(i),
          [key]: "x",
        })),
        key,
      ).toBe(false);
    expect(codexAskRunConfined(codexTaskArgs, (i) => ({ ...i.base }))).toBe(false);
  });

  it("the hello declares askrule.v1 when the Claude launcher is confined, whatever Codex's check or this computer's switch says", () => {
    const only = [...DEFAULT_CAPABILITIES, "askrule.v1", "idgate.v1"];
    expect(engineHelloCapabilities(ON)).toEqual(only);
    expect(engineHelloCapabilities(OFF)).toEqual(only);
    expect(engineHelloCapabilities(ON, { claude: () => true, codex: () => false })).toEqual(only);
    expect(engineHelloCapabilities(OFF, { claude: () => true, codex: () => false })).toEqual(only);
    expect(engineHelloCapabilities(ON, { claude: () => false, codex: () => true })).toBeUndefined();
    expect(
      engineHelloCapabilities(OFF, { claude: () => false, codex: () => true }),
    ).toBeUndefined();
  });

  it("askrule.codex.v1 is declared only on top of askrule.v1 and only with this computer's Codex Ask switch on", () => {
    const all = { claude: () => true, codex: () => true };
    expect(engineHelloCapabilities(ON)).not.toContain("askrule.codex.v1");
    expect(engineHelloCapabilities(ON, { ...all, codexAsk: () => false })).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
    ]);
    expect(engineHelloCapabilities(ON, { ...all, codexAsk: () => true })).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
      "askrule.codex.v1",
    ]);
    expect(engineHelloCapabilities(OFF, { ...all, codexAsk: () => true })).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
      "askrule.codex.v1",
    ]);
    expect(
      engineHelloCapabilities(ON, { claude: () => true, codex: () => false, codexAsk: () => true }),
    ).toEqual([...DEFAULT_CAPABILITIES, "askrule.v1", "idgate.v1"]);
  });
});
