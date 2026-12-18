// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CodexHost } from "../src/session-bind/codex-host.js";
import {
  codexIdle,
  extractCodexTurn,
  nonOpenAiNotice,
  threadModel,
  type RolloutRecord,
} from "../src/session-bind/codex-rollout.js";

const NONCE = "0123456789abcdef0123456789abcdef";
const started = (id: string, trigger = "queue"): RolloutRecord => ({
  type: "event_msg",
  payload: { type: "task_started", turn_attribution: { turn_id: id, turn_trigger: trigger } },
});
const userMsg = (id: string, text: string): RolloutRecord => ({
  type: "event_msg",
  payload: {
    type: "item_completed",
    turn_id: id,
    item: { type: "UserMessage", content: [{ type: "text", text }] },
  },
});
const done = (id: string, last: string | null = null): RolloutRecord => ({
  type: "event_msg",
  payload: { type: "task_complete", turn_id: id, last_agent_message: last },
});
const agent = (id: string, message: string): RolloutRecord => ({
  type: "event_msg",
  payload: { type: "agent_message", turn_id: id, message },
});

describe("codex rollout", () => {
  it("maps the nonce to the turn by turn_id and takes that turn's answer, not another turn's", () => {
    const recs = [
      started("t1", "exec"),
      userMsg("t1", "owner question"),
      agent("t1", "OWNER ANSWER"),
      done("t1", "OWNER ANSWER"),
      started("t2"),
      userMsg("t2", `[Baoboo message · tag=${NONCE}] hi`),
      agent("t2", "friend answer"),
      done("t2", "friend answer"),
      started("t3", "user"),
      userMsg("t3", "owner again"),
      agent("t3", "OWNER AGAIN"),
      done("t3", "OWNER AGAIN"),
    ];
    expect(extractCodexTurn(recs, NONCE)).toMatchObject({
      seen: true,
      complete: true,
      text: "friend answer",
    });
  });
  it("a running turn is not complete; an unknown nonce is not seen; an errored turn has no text", () => {
    expect(extractCodexTurn([started("t2"), userMsg("t2", `tag=${NONCE}`)], NONCE)).toMatchObject({
      seen: true,
      complete: false,
    });
    expect(
      extractCodexTurn([started("t2"), userMsg("t2", "other"), done("t2", "x")], NONCE),
    ).toMatchObject({ seen: false });
    expect(
      extractCodexTurn([started("t2"), userMsg("t2", `tag=${NONCE}`), done("t2", null)], NONCE),
    ).toMatchObject({ seen: true, complete: true, text: null });
  });
  it("idle = every started turn completed", () => {
    expect(codexIdle([started("a"), done("a")])).toBe(true);
    expect(codexIdle([started("a"), done("a"), started("b")])).toBe(false);
    expect(codexIdle([])).toBe(true);
  });
});

describe("codex host flags", () => {
  const binding = {
    host: "codex" as const,
    nativeSessionId: "019a-x",
    workdir: "/tmp",
    transport: "codex_exec" as const,
    boundAt: "",
    permissionSnapshot: null,
    mode: "collaborate" as const,
  };
  it("resume is on, live is off unless the flag is set, Windows is off", () => {
    expect(new CodexHost({ binding, platform: "darwin" }).capabilities()).toMatchObject({
      live: false,
      resume: true,
    });
    expect(
      new CodexHost({ binding, platform: "darwin", liveEnabled: true }).capabilities(),
    ).toMatchObject({ live: true, resume: true });
    expect(new CodexHost({ binding, platform: "win32" }).capabilities()).toMatchObject({
      live: false,
      resume: false,
    });
  });
  it("never says closed when a Codex process is running that it cannot attribute to the thread", async () => {
    const mk = (ps: string[] | undefined) =>
      new CodexHost({
        binding,
        platform: "darwin",
        processList: () => ps?.map((args) => ({ args })),
      });
    expect(await mk(["/bin/zsh", "vim x"]).detect("019a-x")).toBe("closed");
    expect(await mk(["/usr/local/bin/codex resume 019a-x"]).detect("019a-x")).toBe("open");
    expect(
      await mk(["/Users/me/.codex/bin/codex app-server --listen unix://"]).detect("019a-x"),
    ).toBe("unknown");
    expect(await mk(undefined).detect("019a-x")).toBe("unknown");
  });
  it("reads the rollout of its thread", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "codex-home-"));
    const dir = path.join(home, "sessions", "2026", "11", "10");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "rollout-2026-11-10T00-00-00-019a-x.jsonl"),
      [started("t"), userMsg("t", `tag=${NONCE}`), done("t", "answer")]
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
    );
    const h = new CodexHost({ binding, platform: "darwin", codexHome: home, liveEnabled: true });
    expect(h.peekTurn(NONCE)).toMatchObject({ seen: true, complete: true, text: "answer" });
    expect(await h.isIdle()).toBe(true);
  });
});

describe("model notice (PARITY: Codex parity is reliable on the default OpenAI model only)", () => {
  const settings = (provider: string, model: string): RolloutRecord =>
    ({
      type: "event_msg",
      payload: {
        type: "thread_settings_applied",
        thread_settings: { model_provider_id: provider, model },
      },
    }) as RolloutRecord;
  it("a non-OpenAI thread gets a one-line notice, an OpenAI or unknown one does not", () => {
    expect(nonOpenAiNotice(threadModel([settings("claude-bridge", "claude-opus-5-5")]))).toMatch(
      /claude-opus-5-5 \(claude-bridge\), not an OpenAI model/,
    );
    expect(nonOpenAiNotice(threadModel([settings("openai", "gpt-6.1-sol")]))).toBeUndefined();
    expect(nonOpenAiNotice(threadModel([]))).toBeUndefined();
    expect(
      nonOpenAiNotice(threadModel([settings("openai", "a"), settings("deepseek", "b")])),
    ).toContain("deepseek");
  });
});

describe("on Codex rollouts", () => {
  it("another user message inside the turn (steered in) makes it mixed: nothing is forwarded", () => {
    const recs = [
      started("t2"),
      userMsg("t2", `[Baoboo message · tag=${NONCE}] hi`),
      userMsg("t2", "owner private follow-up"),
      agent("t2", "answer covering both"),
      done("t2", "answer covering both"),
    ];
    expect(extractCodexTurn(recs, NONCE)).toMatchObject({
      seen: true,
      complete: true,
      mixed: true,
      text: null,
    });
  });
  it("a clean turn is not mixed; the owner's turn before and after is not part of it", () => {
    const recs = [
      started("t1", "user"),
      userMsg("t1", "owner"),
      done("t1", "x"),
      started("t2"),
      userMsg("t2", `tag=${NONCE}`),
      done("t2", "friend"),
      started("t3", "user"),
      userMsg("t3", "owner again"),
      done("t3", "y"),
    ];
    expect(extractCodexTurn(recs, NONCE)).toMatchObject({ mixed: false, text: "friend" });
  });
});
