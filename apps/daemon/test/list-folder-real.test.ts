// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listProjectFolder } from "../src/tasks/list-folder.js";
import { askEnv, runAsk } from "../src/tasks/ask-claude.js";
import { TaskReplyHost } from "../src/tasks/reply-mcp.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";
import { realHost } from "./realhost.js";

describe("real host: Claude Code 2.1.325 on the Ask path", () => {
  const rh = realHost("walk1211 list_folder");
  let root = "";
  let project = "";
  let source = "";
  let transcript = "";
  const host = new TaskReplyHost();
  const note = (name: string, v: unknown) => console.log(`EVIDENCE ${name} ${JSON.stringify(v)}`);

  beforeAll(async () => {
    if (!(await rh.ready())) return;
    root = fs.mkdtempSync(
      path.join(process.env.BAOBOO_TEST_RUN_ROOT ?? process.env.TMPDIR!, "walk1211-"),
    );
    project = path.join(root, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, "main.ts"), "export const answer = 42;\n");
    for (const d of ["alpha-docs", "beta-src"]) fs.mkdirSync(path.join(project, d));
    source = crypto.randomUUID();
    const s = spawnSync(
      "claude",
      [
        "-p",
        "--model",
        "haiku",
        "--session-id",
        source,
        "--output-format",
        "json",
        "--strict-mcp-config",
        "Remember the word PLUM. Reply only: ok",
      ],
      { cwd: project, encoding: "utf8", timeout: 180_000 },
    );
    if (s.status !== 0)
      rh.notMeasured(
        `the source session could not be made: ${(s.stdout + s.stderr).slice(0, 200)}`,
      );
    const projects = path.join(rh.dir!, "projects");
    transcript =
      fs
        .readdirSync(projects)
        .map((d) => path.join(projects, d, `${source}.jsonl`))
        .find((f) => fs.existsSync(f)) ?? "";
    await host.start();
  }, 300_000);
  beforeEach(() => rh.failUnlessMeasured());
  afterAll(async () => {
    await host.stop();
    fs.rmSync(path.join(os.tmpdir(), `claude-${process.getuid?.() ?? ""}`), {
      recursive: true,
      force: true,
    });
    if (transcript) note("measuring-login-folder", { folder: path.dirname(transcript) });
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const ask = async (o: {
    env: NodeJS.ProcessEnv;
    prompt: string;
    timeoutMs: number;
    post?: (text: string) => Promise<{ ok: boolean }>;
  }) => {
    const reg = host.register({
      listFolder: (p: unknown) => listProjectFolder(project, p),
      post: async (text) =>
        o.post ? ((await o.post(text)) as never) : ({ ok: true, messageId: null } as never),
    });
    const dir = path.join(root, `task-${crypto.randomUUID()}`);
    try {
      return await runAsk({
        claudeBin: "claude",
        cwd: project,
        taskDir: dir,
        mcpConfigPath: path.join(dir, "mcp.json"),
        settingsPath: path.join(dir, "settings.json"),
        mcpConfig: host.configFor(reg.token),
        sourceSessionId: source,
        forkId: crypto.randomUUID(),
        continueFork: false,
        model: "haiku",
        prompt: o.prompt,
        timeoutMs: o.timeoutMs,
        env: o.env,
        rules: BUILTIN_HOST_RULES,
        readDenies: [],
      });
    } finally {
      reg.unregister();
    }
  };
  const wrote: string[] = [];
  it("a friend's 'list the files in your folder' names the top-level folders, with the reply tool", async () => {
    const r = await ask({
      env: askEnv(process.env),
      prompt:
        "A friend asks: Please list the files and folders in your current folder, just the names. Answer with the reply tool.",
      timeoutMs: 150_000,
      post: async (text) => {
        wrote.push(text);
        return { ok: true };
      },
    });
    note("walk1211-list", { status: r.status, wrote, stdout: r.run.stdout.slice(0, 6000) });
    const said = wrote.join("\n");
    expect(said).toContain("alpha-docs");
    expect(said).toContain("beta-src");
    expect(said).toContain("main.ts");
    expect(said.toLowerCase()).not.toMatch(/ask the owner|owner of this ai/);
    expect(r.run.stdout).toContain("list_folder");
  }, 200_000);
});
