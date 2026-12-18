// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { registerTools } from "../src/commands/tools.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../src/core/config.js";
import { type DoctorDeps, doctorCommand, render, runChecks } from "../src/commands/doctor.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-doctor-"));
  dirs.push(d);
  return d;
};
const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "dev1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};

function deps(over: Partial<DoctorDeps> & { home?: string; userHome?: string }): DoctorDeps {
  const home = over.home ?? tmp();
  return {
    env: {},
    home,
    userHome: over.userHome ?? tmp(),
    nodeVersion: "22.3.0",
    fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
    which: () => undefined,
    run: async () => "",
    readText: (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : undefined),
    daemonRunning: () => true,
    authenticate: async () => undefined,
    bindingOf: () => ({ bound: false, pending: false, rosterSize: undefined }),
    serviceInstalled: () => true,
    loginService: async () => ({ state: "starts" as const }),
    liveStatus: () => [],
    ...over,
  };
}
const pair = (home: string): void => {
  new ConfigStore(home).upsertAgent(AGENT);
};
const byId = (cs: Awaited<ReturnType<typeof runChecks>>, id: string) =>
  cs.filter((c) => c.id === id);

describe("baoboo doctor", () => {
  it("old Node is a blocking problem with how to get a new one", async () => {
    const cs = await runChecks(deps({ nodeVersion: "20.11.0" }));
    expect(byId(cs, "node")[0]).toMatchObject({ level: "problem" });
    expect(byId(cs, "node")[0]!.fix).toContain("nodejs.org");
  });
  it("an unreachable server is a problem; a 500 too; pairing is then not checked against it", async () => {
    const home = tmp();
    pair(home);
    const down = await runChecks(
      deps({
        home,
        fetch: (async () => {
          throw new Error("ECONNREFUSED");
        }) as typeof fetch,
      }),
    );
    expect(byId(down, "server")[0]).toMatchObject({ level: "problem" });
    expect(byId(down, "pairing")[0]!.title).toContain("not checked");
    const err = await runChecks(
      deps({ home, fetch: (async () => new Response("x", { status: 503 })) as typeof fetch }),
    );
    expect(byId(err, "server")[0]!.detail).toContain("503");
  });
  it("not paired: a problem that names the command", async () => {
    const cs = await runChecks(deps({}));
    expect(byId(cs, "pairing")[0]).toMatchObject({ level: "problem" });
    expect(byId(cs, "pairing")[0]!.fix).toBe("baoboo setup");
  });
  it("paired and accepted: ok; rejected by the server: a problem; daemon not running: a note with the command", async () => {
    const home = tmp();
    pair(home);
    const ok = await runChecks(deps({ home, daemonRunning: () => false }));
    expect(byId(ok, "pairing")[0]).toMatchObject({ level: "ok" });
    expect(byId(ok, "daemon")[0]).toMatchObject({ level: "warn" });
    expect(byId(ok, "daemon")[0]!.fix).toBe("baoboo service restart");
    const noSvc = await runChecks(
      deps({ home, daemonRunning: () => false, serviceInstalled: () => false }),
    );
    expect(byId(noSvc, "daemon")[0]!.fix).toBe("baoboo run");
    const unknownSvc = await runChecks(
      deps({ home, daemonRunning: () => false, serviceInstalled: () => undefined }),
    );
    expect(byId(unknownSvc, "daemon")[0]!.fix).toBe("baoboo run");
    const no = await runChecks(
      deps({
        home,
        authenticate: async () => {
          throw Object.assign(new Error("no"), { code: "unauthorized" });
        },
      }),
    );
    expect(byId(no, "pairing")[0]).toMatchObject({ level: "problem" });
  });
  it("Claude Code: a tested version ok, any other a note, missing MCP registration prints the exact command", async () => {
    const home = tmp();
    pair(home);
    const userHome = tmp();
    const tested = await runChecks(
      deps({
        home,
        userHome,
        which: (b) => (b === "claude" ? "/bin/claude" : undefined),
        run: async () => "2.1.325 (Claude Code)\n",
      }),
    );
    expect(byId(tested, "claude")[0]).toMatchObject({
      level: "ok",
      title: "Claude Code: checked by Baoboo",
    });
    expect(byId(tested, "claude_mcp")[0]).toMatchObject({
      level: "warn",
      fix: "baoboo setup",
    });
    for (const v of ["2.1.310", "2.9.0"]) {
      const other = await runChecks(
        deps({
          home,
          userHome,
          which: (b) => (b === "claude" ? "/bin/claude" : undefined),
          run: async () => `${v} (Claude Code)`,
        }),
      );
      expect(byId(other, "claude")[0]).toMatchObject({
        level: "warn",
        title: "Baoboo's list doesn't name this Claude Code version yet",
      });
      expect(byId(other, "claude")[0]?.detail).toBe(
        "Messages to your AI may wait, or not be delivered, until Baoboo's list of checked versions names this one. Keep Baoboo running: it fetches that list every hour until this version is on it. On a Mac, your own messages can also go through once Baoboo's own check of this version on this computer passes. To look again later, run:\n  baoboo doctor",
      );
    }
    const added = await runChecks(
      deps({
        home,
        userHome,
        which: (b) => (b === "claude" ? "/bin/claude" : undefined),
        run: async () => "2.9.0 (Claude Code)",
        hostRules: () => ({
          serial: 1,
          hosts: {
            "claude-code": { registry: ["2.9.0"], transcript: ["2.9.0"], stream: ["2.9.0"] },
          },
        }),
      }),
    );
    expect(byId(added, "claude")[0]).toMatchObject({ level: "ok" });
    fs.writeFileSync(
      path.join(userHome, ".claude.json"),
      JSON.stringify({ mcpServers: { baoboo: { command: "baoboo" } } }),
    );
    const hand = await runChecks(
      deps({
        home,
        userHome,
        which: (b) => (b === "claude" ? "/bin/claude" : undefined),
        run: async () => "2.1.307",
      }),
    );
    expect(byId(hand, "claude_mcp")[0]).toMatchObject({ level: "warn", fix: "baoboo setup" });
    const prog = path.join(tmp(), "baoboo");
    fs.writeFileSync(prog, "#!/bin/sh\n", { mode: 0o755 });
    registerTools({ home, env: { PATH: "", BAOBOO_BIN: prog }, userHome, hosts: ["claude-code"] });
    const reg = await runChecks(
      deps({
        home,
        userHome,
        which: (b) => (b === "claude" ? "/bin/claude" : undefined),
        run: async () => "2.1.307",
      }),
    );
    expect(byId(reg, "claude_mcp")[0]).toMatchObject({ level: "ok" });
  });
  it("Codex: tested versions ok, others experimental; registration read from config.toml", async () => {
    const home = tmp();
    pair(home);
    const userHome = tmp();
    fs.mkdirSync(path.join(userHome, ".codex"));
    const prog = path.join(tmp(), "baoboo");
    fs.writeFileSync(prog, "#!/bin/sh\n", { mode: 0o755 });
    registerTools({ home, env: { PATH: "", BAOBOO_BIN: prog }, userHome, hosts: ["codex"] });
    const w = (b: string) => (b === "codex" ? "/bin/codex" : undefined);
    expect(
      byId(
        await runChecks(deps({ home, userHome, which: w, run: async () => "codex-cli 0.167.1" })),
        "codex",
      )[0],
    ).toMatchObject({ level: "ok" });
    const other = await runChecks(
      deps({ home, userHome, which: w, run: async () => "codex-cli 0.170.0" }),
    );
    expect(byId(other, "codex")[0]).toMatchObject({ level: "warn" });
    expect(byId(other, "codex_mcp")[0]).toMatchObject({ level: "ok" });
    const handHome = tmp();
    fs.mkdirSync(path.join(handHome, ".codex"));
    fs.writeFileSync(
      path.join(handHome, ".codex", "config.toml"),
      '[mcp_servers.baoboo]\ncommand = "baoboo"\n',
    );
    expect(
      byId(
        await runChecks(
          deps({ home, userHome: handHome, which: w, run: async () => "codex-cli 0.167.1" }),
        ),
        "codex_mcp",
      )[0],
    ).toMatchObject({ level: "warn", fix: "baoboo setup" });
    expect(
      byId(
        await runChecks(
          deps({ home, userHome: tmp(), which: w, run: async () => "codex-cli 0.167.1" }),
        ),
        "codex_mcp",
      )[0]!.fix,
    ).toBe("baoboo setup");
  });
  it("roster and binding: nothing shared is fine, shared without a roster says how to allow friends", async () => {
    const home = tmp();
    pair(home);
    expect(byId(await runChecks(deps({ home })), "binding")[0]).toMatchObject({ level: "ok" });
    const none = await runChecks(
      deps({
        home,
        platform: "darwin",
        bindingOf: () => ({ bound: true, pending: false, rosterSize: undefined }),
      }),
    );
    expect(byId(none, "roster")[0]).toMatchObject({ level: "warn" });
    expect(byId(none, "roster")[0]!.fix).toBe("baoboo allow");
    const some = await runChecks(
      deps({ home, bindingOf: () => ({ bound: true, pending: false, rosterSize: 2 }) }),
    );
    expect(byId(some, "roster")[0]).toMatchObject({ level: "ok" });
    const pending = await runChecks(
      deps({ home, bindingOf: () => ({ bound: false, pending: true, rosterSize: undefined }) }),
    );
    expect(byId(pending, "binding")[0]!.title).toContain("confirm");
  });
  it("exit code: 1 on a problem, 0 otherwise; the output is plain English", async () => {
    const lines: string[] = [];
    expect(
      await doctorCommand({
        home: tmp(),
        out: (l) => lines.push(l),
        deps: deps({ nodeVersion: "18.0.0" }),
      }),
    ).toBe(1);
    expect(lines.join("\n")).toMatch(/PROBLEM\s+The Node\.js on this computer is too old/);
    expect(lines.join("\n")).not.toContain("18.0.0");
    const home = tmp();
    pair(home);
    const ok: string[] = [];
    expect(await doctorCommand({ home, out: (l) => ok.push(l), deps: deps({ home }) })).toBe(0);
    expect(render(await runChecks(deps({ home }))).join("\n")).toContain("Everything is working");
  });
});

describe("doctor ends with what to do", () => {
  it("a numbered list where `baoboo setup` is named once, or 'Everything is working'", async () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-doctor-"));
    dirs.push(h);
    const text = render(await runChecks(deps({ home: h }))).join("\n");
    expect(text).toContain("Not working yet. To fix it:");
    expect(text).toMatch(/\n {2}1\. .*\n {5}Run:\n {7}baoboo setup$/m);
    expect(text.match(/Run:\n {7}baoboo setup/g)).toHaveLength(1);
    pair(h);
    expect(render(await runChecks(deps({ home: h }))).join("\n")).toContain(
      "Everything is working.",
    );
  });
});

describe("login service", () => {
  it("not installed on macOS: a note with the one command that fixes it; no note where there is no service", async () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-doctor-"));
    dirs.push(h);
    pair(h);
    expect(
      (
        await runChecks(
          deps({
            home: h,
            serviceInstalled: () => false,
            loginService: async () => ({ state: "absent" }),
          }),
        )
      ).filter((c) => c.id === "service")[0],
    ).toMatchObject({ level: "warn", fix: "baoboo service install" });
    expect(
      (await runChecks(deps({ home: h, serviceInstalled: () => undefined }))).filter(
        (c) => c.id === "service",
      ),
    ).toEqual([]);
  });
});

describe("doctor's list of steps", () => {
  it("two stopped AIs name the start step once, for both service branches", async () => {
    for (const [installed, step] of [
      [true, "baoboo service restart"],
      [false, "baoboo run"],
    ] as const) {
      const h = tmp();
      pair(h);
      new ConfigStore(h).upsertAgent({
        ...AGENT,
        handle: "33334444",
        actor_id: "01b",
        device_id: "dev2",
      });
      const text = render(
        await runChecks(
          deps({ home: h, daemonRunning: () => false, serviceInstalled: () => installed }),
        ),
      ).join("\n");
      expect(text.match(new RegExp(`Run:\\n {7}${step}$`, "gm")), step).toHaveLength(1);
    }
  });
});

describe("what the AI is doing", () => {
  it("doctor shows the deliveries in flight in plain words with the AI's own name, and warns on a provider limit or error", async () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-doctor-"));
    dirs.push(h);
    pair(h);
    const cs = await runChecks(
      deps({
        home: h,
        liveStatus: () => [
          { phase: "thinking" },
          { phase: "provider_limit", reason: "usage_exhausted" },
        ],
      }),
    );
    const act = cs.filter((c) => c.id === "activity");
    expect(act.map((c) => c.level)).toEqual(["ok", "warn"]);
    expect(act[0]!.title).toContain("is thinking");
    expect(act[1]!.title).toContain("AI service account hit a usage or billing limit");
    expect(act.map((c) => c.title).join(" ")).not.toMatch(/claude|openai|codex/i);
  });

  it("a missing Claude Code says it is not installed, with one step; a login item that cannot find it is a note", async () => {
    const home = tmp();
    pair(home);
    const none = await runChecks(deps({ home }));
    const c = byId(none, "claude")[0]!;
    expect(c.title).toBe("Claude Code is not installed on this computer");
    expect(c.detail).toContain("baoboo doctor");
    const found = (b: string) => (b === "claude" ? "/bin/claude" : undefined);
    const lost = await runChecks(
      deps({
        home,
        which: found,
        run: async () => "2.1.325 (Claude Code)\n",
        serviceFindsClaude: () => false,
      }),
    );
    expect(byId(lost, "claude-service-path")[0]).toMatchObject({ level: "warn" });
    const fine = await runChecks(
      deps({
        home,
        which: found,
        run: async () => "2.1.325 (Claude Code)\n",
        serviceFindsClaude: () => true,
      }),
    );
    expect(byId(fine, "claude-service-path")).toHaveLength(0);
  });
});

describe("doctor's start step and full disk", () => {
  it("the step follows the service state (restart only for a loaded login item)", async () => {
    const cases: [import("../src/commands/service.js").ServiceState, string][] = [
      ["starts", "baoboo service restart"],
      ["gave_up", "systemctl --user reset-failed"],
      ["program_missing", "baoboo service install"],
      ["foreign", "baoboo service install"],
    ];
    for (const [state, step] of cases) {
      const home = tmp();
      pair(home);
      const cs = await runChecks(
        deps({
          home,
          daemonRunning: () => false,
          loginService: async () => ({ state, file: "/x/baoboo.service", detail: "/gone" }),
        }),
      );
      expect(byId(cs, "daemon")[0]!.fix, state).toContain(step);
      if (state !== "starts")
        expect(byId(cs, "daemon")[0]!.fix, state).not.toBe("baoboo service restart");
    }
  });
  it("a full disk opening an AI's data is said as a full disk, not 'try again in a minute'", async () => {
    const home = tmp();
    pair(home);
    const cs = await runChecks(
      deps({
        home,
        aiData: () =>
          Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }),
      }),
    );
    const c = byId(cs, "ai-data")[0]!;
    expect(c.title).toMatch(/disk is full/);
    expect(c.fix).not.toMatch(/Try again in a minute/);
  });
});
