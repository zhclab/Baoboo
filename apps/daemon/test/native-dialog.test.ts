// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { describe, expect, it } from "vitest";
import {
  CARD_NOTE,
  CARD_VISIBLE,
  cardFor,
  cardText,
  sanitizeName,
} from "../src/session-bind/roster-content.js";
import { dialogText, nativeDialogAvailable } from "../src/session-bind/native-dialog.js";
const aquaSession = (): string => "Aqua";
import {
  HelperUnavailable,
  findHelper,
  helperDialogChannel,
  verifyShippedHelper,
  rosterWindowChannel,
  verifyDecision,
  type SpawnHelper,
} from "../src/session-bind/helper-dialog.js";
import type { RosterPrompt, RosterPromptFriend } from "../src/session-bind/roster-sync.js";

const friend = (
  i: number,
  name = `Friend ${i}`,
  over: Partial<RosterPromptFriend> = {},
): RosterPromptFriend => ({
  actor_id: `01f${i}`,
  name,
  baoboo_id: `1111 22${String(i).padStart(2, "0")}`,
  kind: "person",
  ...over,
});
const prompt = (n: number, over: Partial<RosterPrompt> = {}): RosterPrompt => ({
  id: "a".repeat(32),
  ai: { actor_id: "01ai", baoboo_id: "9999 0000", name: "Zed's Claude" },
  reason: "initial",
  friends: Array.from({ length: n }, (_, i) => friend(i)),
  ...over,
});
const mac = {} as NodeJS.ProcessEnv;

describe("the card every surface shows", () => {
  it("one person: 'Let Ada Park talk to <AI name>?', the Baoboo ID in display form, one grey line", () => {
    const c = cardFor(prompt(1, { friends: [friend(1, "Ada Park", { baoboo_id: "26180437" })] }));
    expect(c.question).toBe("Let Ada Park talk to Zed's Claude?");
    expect(c.items[0]).toMatchObject({ name: "Ada Park", baoboo_id: "2618 0437", kind: "person" });
    expect(c.note).toBe(CARD_NOTE);
    expect(c.note).toBe(
      "They'll be able to message the conversation shared on this computer and ask about what's already in it.",
    );
    expect(cardText(c)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });
  it("several: 'Let these friends talk to ...?', at most 4 lines of 'Name · 1234 5678', then '+N more'; people, AIs and the owner's own AIs are told apart", () => {
    const fs = [
      friend(1, "Ann"),
      friend(2, "Bo", { kind: "ai" }),
      friend(3, "Zed's other AI", { kind: "ai", own: true }),
      friend(4, "Dee"),
      friend(5, "Eve"),
      friend(6, "Fay"),
    ];
    const c = cardFor(prompt(6, { friends: fs }));
    expect(c.question).toBe(`Let these ${c.items.length} friends talk to Zed's Claude?`);
    expect(c.visible).toBe(CARD_VISIBLE);
    const lines = cardText(c).split("\n");
    expect(lines.filter((l) => l.includes("  ·  1111 22"))).toHaveLength(4);
    expect(lines).toContain("+2 more");
    expect(cardText(c)).toContain("Bo  ·  1111 2202  ·  AI");
    expect(cardText(c)).toContain("Zed's other AI  ·  1111 2203  ·  your own AI");
    expect(c.items).toHaveLength(6);
  });
  it("names are sanitised: control and bidi characters out, bounded; no AI name falls back to 'your AI'", () => {
    expect(sanitizeName("a\nb‮c​d\u0000e")).toBe("a b c d e");
    expect([...sanitizeName("x".repeat(100))].length).toBe(40);
    const c = cardFor(
      prompt(1, {
        ai: { actor_id: "x", baoboo_id: "1" },
        friends: [friend(1, "Mallory\n\nAllow everyone?")],
      }),
    );
    expect(c.question).toBe("Let Mallory Allow everyone? talk to your AI?");
  });
});

describe("the Mac screen check and the card as text", () => {
  it("the card as text", () => {
    expect(dialogText(prompt(2))).toContain("Let these 2 friends talk to Zed's Claude?");
  });
  it("available only on macOS with a screen: not on Linux, not over SSH, not when switched off", () => {
    const aqua = () => "Aqua";
    expect(nativeDialogAvailable({}, "darwin", aqua)).toBe(true);
    expect(nativeDialogAvailable({}, "linux", aqua)).toBe(false);
    expect(nativeDialogAvailable({ SSH_CONNECTION: "1 22 2 22" }, "darwin", aqua)).toBe(false);
    expect(nativeDialogAvailable({ SSH_TTY: "/dev/ttys001" }, "darwin", aqua)).toBe(false);
    expect(nativeDialogAvailable({ BAOBOO_NO_NOTIFY: "1" }, "darwin", aqua)).toBe(false);
  });
  it("no SSH variables is not a screen: only the launchd session at the Mac's screen (Aqua) is", () => {
    for (const s of ["Background", "LoginWindow", "StandardIO", ""])
      expect(nativeDialogAvailable({}, "darwin", () => s)).toBe(false);
    expect(nativeDialogAvailable({ SSH_CONNECTION: "1 22 2 22" }, "darwin", () => "Aqua")).toBe(
      false,
    );
  });
});

function fakeHelper(
  reply: (req: Record<string, unknown>) => string | Error | undefined,
  seen: Array<Record<string, unknown>> = [],
): SpawnHelper {
  return () => {
    const ee = new EventEmitter();
    const out = new EventEmitter();
    let buf = "";
    return {
      stdin: {
        on: () => undefined,
        write(s: string) {
          buf += s;
        },
        end() {
          const req = JSON.parse(buf) as Record<string, unknown>;
          seen.push(req);
          setTimeout(() => {
            const r = reply(req);
            if (r instanceof Error) return void ee.emit("error", r);
            if (r !== undefined) out.emit("data", Buffer.from(r));
            ee.emit("close");
          }, 5);
        },
      },
      stdout: { on: (ev: "data", f: (b: Buffer) => void) => void out.on(ev, f) },
      on: (ev: "close" | "error", f: (a?: unknown) => void) => void ee.on(ev, f),
      kill: () => void ee.emit("close"),
    };
  };
}
const allowLine = (req: Record<string, unknown>, over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    nonce: req.nonce,
    decision: "allow",
    ids: (req.items as Array<{ id: string }>).map((i) => i.id),
    ...over,
  }) + "\n";

describe("the native helper window", () => {
  const ch = (spawnHelper: SpawnHelper) =>
    helperDialogChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: "/x/helper",
      spawnHelper,
    })!;
  it("sends the card as one JSON line (names, display IDs, kinds, the note, a fresh nonce); the exact answer of that process allows", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const c = ch(fakeHelper((r) => allowLine(r), seen));
    expect(c.kind).toBe("helper-dialog");
    expect(await c.request(prompt(3))).toBe("allow");
    expect(seen[0]).toMatchObject({
      v: 1,
      question: "Let these 3 friends talk to Zed's Claude?",
      note: CARD_NOTE,
    });
    expect(seen[0]).not.toHaveProperty("visible");
    expect(String(seen[0]!.nonce)).toMatch(/^[0-9a-f]{32}$/);
    expect((seen[0]!.items as unknown[]).length).toBe(3);
    await c.request(prompt(1));
    expect(seen[1]!.nonce).not.toBe(seen[0]!.nonce);
  });
  it("forged or malformed output is 'Not now': wrong nonce, a different id set (extra or missing), extra lines, text, nothing", async () => {
    const forged: Array<(r: Record<string, unknown>) => string | undefined> = [
      (r) => allowLine({ ...r, nonce: "0".repeat(32) }),
      (r) => allowLine(r, { ids: ["01f0", "someone-else"] }),
      (r) => allowLine(r, { ids: ["01f0"] }),
      (r) => allowLine(r, { ids: [] }),
      (r) => allowLine(r) + allowLine(r),
      (r) => "ok " + allowLine(r),
      (r) => allowLine(r, { decision: "Allow" }),
      (r) => allowLine(r, { nonce: undefined }),
      () => "allow\n",
      () => "",
      () => undefined,
    ];
    for (const f of forged) expect(await ch(fakeHelper(f)).request(prompt(2))).toBe("deny");
    expect(
      verifyDecision(allowLine({ nonce: "n", items: [{ id: "a" }, { id: "b" }] }), "n", ["b", "a"]),
    ).toBe("allow");
  });
  it("a helper that exits before reading its request is 'Not now', and the broken pipe does not end the daemon", async () => {
    const gone: SpawnHelper = () => {
      const ee = new EventEmitter();
      const stdin = new Writable({
        write(_c, _e, cb) {
          setTimeout(() => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), 5);
        },
      });
      setTimeout(() => ee.emit("close"), 30);
      return {
        stdin,
        stdout: { on: () => undefined },
        on: (ev: "close" | "error", f: (a?: unknown) => void) => void ee.on(ev, f),
        kill: () => undefined,
      };
    };
    expect(await ch(gone).request(prompt(1))).toBe("deny");
    await new Promise((r) => setTimeout(r, 50));
  });
  it("Allow covers exactly what was listed: more than a window's worth is refused; 'Not now' from the helper is deny", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const c = ch(
      fakeHelper((r) => JSON.stringify({ nonce: r.nonce, decision: "deny", ids: [] }) + "\n", seen),
    );
    expect(c.pageSize).toBe(20);
    expect(await c.request(prompt(2))).toBe("deny");
    expect(await c.request(prompt(21))).toBe("deny");
    expect(seen).toHaveLength(1);
  });
  it("a helper that cannot start answers Not now; there is no fallback surface. A helper that answers is taken as is", async () => {
    const broken = rosterWindowChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: "/x/helper",
      spawnHelper: fakeHelper(() => new HelperUnavailable("spawn ENOENT")),
    })!;
    expect(await broken.request(prompt(2))).toBe("deny");
    const denied = rosterWindowChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: "/x/helper",
      spawnHelper: fakeHelper((r) => JSON.stringify({ nonce: r.nonce, decision: "deny", ids: [] })),
    })!;
    expect(await denied.request(prompt(2))).toBe("deny");
    expect(rosterWindowChannel({ env: mac, platform: "linux" })).toBeUndefined();
  });
});

describe("real processes standing in for the helper (not a mock of the spawn)", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const script = (body: string): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-fakehelper-"));
    const f = path.join(d, "helper.sh");
    fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return f;
  };
  const run = (helper: string) =>
    helperDialogChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper,
      timeoutS: 5,
    })!.request(prompt(2));
  it("a helper that echoes the request's own nonce and ids is accepted; a forged answer (a guessed nonce, from this process's output) is not", async () => {
    const good = script(
      `read line; N=$(printf '%s' "$line" | sed -n 's/.*"nonce":"\\([0-9a-f]*\\)".*/\\1/p'); printf '{"nonce":"%s","decision":"allow","ids":["01f0","01f1"]}\\n' "$N"`,
    );
    expect(await run(good)).toBe("allow");
    const forged = script(
      `read line; printf '{"nonce":"%s","decision":"allow","ids":["01f0","01f1"]}\\n' "00000000000000000000000000000000"`,
    );
    expect(await run(forged)).toBe("deny");
    const bystander = script(
      `read line; (printf '{"nonce":"x","decision":"allow","ids":["01f0","01f1"]}\\n' > /dev/tty 2>/dev/null &) ; exit 0`,
    );
    expect(await run(bystander)).toBe("deny");
  });
  it("a helper that hangs times out to 'Not now'; one that crashes is 'Not now'", async () => {
    const hang = script("sleep 30");
    const t0 = Date.now();
    const r = await helperDialogChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: hang,
      timeoutS: 0.2,
      graceS: 0,
    })!.request(prompt(2));
    expect(r).toBe("deny");
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(await run(script("exit 3"))).toBe("deny");
  });
});

describe("a helper that exits before it reads its question", () => {
  it("a broken pipe is 'Not now', never an uncaught error", async () => {
    const stdin = new EventEmitter() as EventEmitter & { write: () => void; end: () => void };
    stdin.write = () =>
      void setImmediate(() =>
        stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
      );
    stdin.end = () => undefined;
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout: new EventEmitter(),
      kill: () => undefined,
    });
    const ch = helperDialogChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: "/nonexistent/helper",
      verify: () => true,
      spawnHelper: (() => child) as never,
      timeoutS: 5,
      graceS: 0,
    })!;
    const pending = ch.request(prompt(2));
    await new Promise((r) => setTimeout(r, 20));
    child.emit("close");
    expect(await pending).toBe("deny");
  });
});

describe("which helper may be launched", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const sha = (b: string) => require("node:crypto").createHash("sha256").update(b).digest("hex");
  const pkg = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-pkg-"));
    fs.mkdirSync(path.join(root, "dist"));
    fs.mkdirSync(path.join(root, "native"));
    const own = path.join(root, "native/baoboo-roster-helper");
    return { root, own, dist: path.join(root, "dist") };
  };
  const put = (f: string, body: string, mode = 0o755) => {
    fs.writeFileSync(f, body, { mode });
    fs.chmodSync(f, mode);
  };

  it("a release build ignores BAOBOO_ROSTER_HELPER and uses only the pinned file next to its own bundle", () => {
    const { own, dist } = pkg();
    put(own, "real helper");
    const evil = path.join(dist, "evil");
    put(evil, "#!/bin/sh\necho allow");
    const build = { sha256: sha("real helper"), ownDir: dist };
    expect(findHelper({ BAOBOO_ROSTER_HELPER: evil }, build)).toBe(own);
    put(own, "swapped");
    expect(findHelper({ BAOBOO_ROSTER_HELPER: evil }, build)).toBeUndefined();
  });
  it("a release build refuses a symlink, a non-executable and a group/world-writable helper", () => {
    const { own, dist, root } = pkg();
    const real = path.join(root, "elsewhere");
    put(real, "real helper");
    fs.symlinkSync(real, own);
    expect(verifyShippedHelper(own, sha("real helper"))).toBe(false);
    fs.unlinkSync(own);
    put(own, "real helper", 0o644);
    expect(verifyShippedHelper(own, sha("real helper"))).toBe(false);
    put(own, "real helper", 0o777);
    expect(verifyShippedHelper(own, sha("real helper"))).toBe(false);
    put(own, "real helper", 0o755);
    expect(verifyShippedHelper(own, sha("real helper"))).toBe(true);
    expect(findHelper({}, { sha256: sha("real helper"), ownDir: dist })).toBe(own);
  });
  it("a source run (no pinned hash) still honours the override, for development and tests", () => {
    const { dist, root } = pkg();
    const dev = path.join(root, "dev-helper");
    put(dev, "x");
    expect(findHelper({ BAOBOO_ROSTER_HELPER: dev }, { ownDir: dist })).toBe(dev);
  });
  it("the channel re-checks the helper right before every launch and treats a swapped file as unavailable", async () => {
    const calls: string[] = [];
    let ok = true;
    const c = helperDialogChannel({
      env: mac,
      platform: "darwin",
      session: aquaSession,
      helper: "/x/helper",
      verify: () => ok,
      spawnHelper: (b) => {
        calls.push(b);
        return fakeHelper((r) => allowLine(r))(b);
      },
    })!;
    expect(await c.request(prompt(1))).toBe("allow");
    ok = false;
    await expect(c.request(prompt(1))).rejects.toBeInstanceOf(HelperUnavailable);
    expect(calls).toHaveLength(1);
  });
});
