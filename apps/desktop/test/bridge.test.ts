// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  BridgeError,
  createBridge,
  getDesktopBridge,
  isDesktop,
  parseStatus,
  type InvokeFn,
  type ListenFn,
} from "../src/bridge.js";

const status = {
  version: "0.1.0",
  state: "online",
  paused: false,
  server: "https://api.heybaoboo.com",
  agents: [
    { id: "BB 1234", actor_id: "a", device_id: "d", driver: "claude-code", state: "online" },
  ],
};

function make(invoke: InvokeFn = async () => status) {
  const handlers = new Map<string, (p: unknown) => void>();
  const listen: ListenFn = async (event, h) => {
    handlers.set(event, h);
    return () => handlers.delete(event);
  };
  return { bridge: createBridge(invoke, listen), handlers };
}

const here = path.dirname(fileURLToPath(import.meta.url));

describe("bridge commands", () => {
  it("getStatus calls daemon_status and validates the shape", async () => {
    const invoke = vi.fn(async () => status);
    const { bridge } = make(invoke);
    expect((await bridge.getStatus()).agents[0]?.id).toBe("BB 1234");
    expect(invoke).toHaveBeenCalledWith("daemon_status", undefined);
  });

  it("op-032-session: asking for the device key names the account it is for", async () => {
    const invoke = vi.fn(async () => ({ key_id: "k", public_key: "p", code: "1", name: "Mac" }));
    await make(invoke).bridge.ownerDeviceInfo("account");
    expect(invoke).toHaveBeenCalledWith("owner_device_info", { ownerId: "account" });
  });

  it("notify shows a native notification through the shell's own command (title, and a body only when given)", async () => {
    const invoke = vi.fn(async () => null);
    const { bridge } = make(invoke);
    await bridge.notify({ title: " New message from Ada " });
    expect(invoke).toHaveBeenLastCalledWith("desktop_notify", { title: "New message from Ada" });
    await bridge.notify({ title: "New message from Ada", body: "hi" });
    expect(invoke).toHaveBeenLastCalledWith("desktop_notify", {
      title: "New message from Ada",
      body: "hi",
    });
    await expect(bridge.notify({ title: "  " })).rejects.toMatchObject({ code: "invalid_args" });
    expect(invoke).toHaveBeenCalledTimes(2);
    const lib = fs.readFileSync(path.join(here, "../src-tauri/src/lib.rs"), "utf8");
    expect(lib).toMatch(/fn desktop_notify\(/);
    expect(lib).toContain(".plugin(tauri_plugin_notification::init())");
    const caps = fs.readFileSync(path.join(here, "../src-tauri/capabilities/default.json"), "utf8");
    expect(caps).toContain('"allow-desktop-notify"');
    expect(caps).not.toContain("notification:");
  });

  it("notify carries url and tag only when given; permission and settings go to their own commands; a click event is checked", async () => {
    const invoke = vi.fn(async () => "denied");
    const { bridge, handlers } = make(invoke);
    await bridge.notify({ title: "T", url: "/chat/1", tag: "chat:1" });
    expect(invoke).toHaveBeenLastCalledWith("desktop_notify", {
      title: "T",
      url: "/chat/1",
      tag: "chat:1",
    });
    await bridge.notify({ title: "T" });
    expect(invoke).toHaveBeenLastCalledWith("desktop_notify", { title: "T" });
    expect(await bridge.notifyPermission()).toBe("denied");
    expect(invoke).toHaveBeenLastCalledWith("desktop_notify_permission", undefined);
    expect(await make(async () => "unknown").bridge.notifyPermission()).toBe("unknown");
    await expect(make(async () => "maybe").bridge.notifyPermission()).rejects.toMatchObject({
      code: "bad_response",
    });
    await bridge.openNotificationSettings();
    expect(invoke).toHaveBeenLastCalledWith("desktop_open_notification_settings", undefined);
    const got: string[] = [];
    await bridge.onOpenPath((e) => got.push(e.url));
    handlers.get("baoboo:open")!({ url: "/chat/1" });
    handlers.get("baoboo:open")!({ nope: 1 });
    handlers.get("baoboo:open")!(null);
    expect(got).toEqual(["/chat/1"]);
    const caps = fs.readFileSync(path.join(here, "../src-tauri/capabilities/default.json"), "utf8");
    const build = fs.readFileSync(path.join(here, "../src-tauri/build.rs"), "utf8");
    for (const c of ["desktop-notify-permission", "desktop-open-notification-settings"])
      expect(caps).toContain(`"allow-${c}"`);
    for (const c of ["desktop_notify_permission", "desktop_open_notification_settings"])
      expect(build).toContain(`"${c}"`);
  });

  it("launchAtLogin reads without an argument, sets with one, and is allowed by the capability", async () => {
    const invoke = vi.fn(async () => true);
    const { bridge } = make(invoke);
    expect(await bridge.launchAtLogin()).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("desktop_launch_at_login", {});
    await bridge.launchAtLogin(false);
    expect(invoke).toHaveBeenLastCalledWith("desktop_launch_at_login", { on: false });
    await expect(make(async () => "yes").bridge.launchAtLogin()).rejects.toMatchObject({
      code: "bad_response",
    });
    const caps = fs.readFileSync(path.join(here, "../src-tauri/capabilities/default.json"), "utf8");
    expect(caps).toContain('"allow-desktop-launch-at-login"');
  });

  it("the shell itself pushes the stop notices (not the page), through the same notice code, and says the first close once", () => {
    const lib = fs.readFileSync(path.join(here, "../src-tauri/src/lib.rs"), "utf8");
    expect(lib).toMatch(/fn announce_stop\(/);
    expect(lib).toMatch(/announce_stop\(app, stopped_notice\(sidecar, status, misses\)\);/);
    expect(lib).toMatch(/const UNREACHABLE_READS: u32 = 3;/);
    expect(lib).toMatch(
      /!told_before\(&flag\)[^]*?tell\(&h, closed_notice\(ais_are_paused_now\(\)\), false, true\)/,
    );
    expect(lib).toMatch(/fn tell\([^]*?show_notice\(app, "Baoboo", Some\(text\), None, None\)/);
    expect(lib).toContain(
      "Closing this window leaves Baoboo in the menu bar. Click the icon to open it or manage your AIs.",
    );
    const move = fs.readFileSync(path.join(here, "../src-tauri/src/move.rs"), "utf8");
    expect(move).toContain('pub const MOVE_QUIT: &str = "Quit for now";');
  });

  it("rejects malformed status", async () => {
    const { bridge } = make(async () => ({ ...status, state: "weird" }));
    await expect(bridge.getStatus()).rejects.toMatchObject({ code: "bad_response" });
    expect(() => parseStatus(null)).toThrow(BridgeError);
    expect(() => parseStatus({ ...status, agents: [{ id: 1 }] })).toThrow(BridgeError);
  });

  it("listAgents returns the agent array", async () => {
    const { bridge } = make(async () => status.agents);
    expect(await bridge.listAgents()).toHaveLength(1);
    const bad = make(async () => ({}));
    await expect(bad.bridge.listAgents()).rejects.toMatchObject({ code: "bad_response" });
  });

  it("startPairing trims the token, forwards the name and refuses an empty token", async () => {
    const invoke = vi.fn(async () => ({ handle: "BB 1234", fingerprint: "ab:cd" }));
    const { bridge } = make(invoke);
    expect(await bridge.startPairing("  tok  ", { deviceName: "My Mac" })).toEqual({
      handle: "BB 1234",
      fingerprint: "ab:cd",
    });
    expect(invoke).toHaveBeenCalledWith("daemon_start_pairing", { token: "tok", name: "My Mac" });
    await expect(bridge.startPairing("   ")).rejects.toMatchObject({ code: "invalid_args" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("the bridge has no way to confirm a friend: accepting in the app never stands for the approval window", async () => {
    const invoke = vi.fn(async () => null);
    const { bridge } = make(invoke);
    const b = bridge as unknown as Record<string, unknown>;
    expect(b.confirmFriendLocally).toBeUndefined();
    expect(b.armFriendConfirmation).toBeUndefined();
    const src = fs.readFileSync(path.join(here, "..", "src", "bridge.ts"), "utf8");
    expect(src).not.toMatch(/daemon_friend_(arm|accepted)/);
  });

  it("connectTools / disconnectTools call their commands, validate the answer, and pass at most an actor id", async () => {
    const A = "0193a5c2-7b1e-7000-8000-00000000a002";
    const setupResult = {
      found: ["claude-code"],
      results: [{ app: "claude-code", ok: true, message: "m" }],
      sentence: "Add this session…",
    };
    const invoke = vi.fn(async (cmd: string) =>
      cmd === "daemon_connect_tools" ? setupResult : { results: [] },
    );
    const { bridge } = make(invoke);
    expect(await bridge.connectTools(A)).toEqual(setupResult);
    expect(invoke).toHaveBeenCalledWith("daemon_connect_tools", { agentId: A });
    await bridge.connectTools();
    expect(invoke).toHaveBeenLastCalledWith("daemon_connect_tools", {});
    await expect(bridge.connectTools("../x")).rejects.toMatchObject({ code: "invalid_args" });
    expect(await bridge.disconnectTools()).toEqual([]);
    const bad = make(vi.fn(async () => ({ found: 1 })));
    await expect(bad.bridge.connectTools()).rejects.toMatchObject({ code: "bad_response" });
  });

  it("pause/resume call their commands and return the new status", async () => {
    const invoke = vi.fn<InvokeFn>(async () => ({ ...status, state: "paused", paused: true }));
    const { bridge } = make(invoke);
    expect((await bridge.pauseAll()).paused).toBe(true);
    await bridge.resumeAll();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["daemon_pause", "daemon_resume"]);
  });

  it("stopOthers calls its command and tells whether any still runs", async () => {
    const invoke = vi.fn<InvokeFn>(async () => ({ ...status, others_running: true }));
    const { bridge } = make(invoke);
    expect((await bridge.stopOthers()).others_running).toBe(true);
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["daemon_stop_others"]);
  });

  it("removeEnded calls its command and answers with what is left", async () => {
    const invoke = vi.fn<InvokeFn>(async () => ({ ...status, agents: [] }));
    const { bridge } = make(invoke);
    expect((await bridge.removeEnded()).agents).toEqual([]);
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(["daemon_remove_ended"]);
  });

  it("beginSystemBrowserSignIn passes the provider and attempt ID", async () => {
    const invoke = vi.fn(async () => null);
    const { bridge } = make(invoke);
    await bridge.beginSystemBrowserSignIn("google", "google-attempt");
    expect(invoke).toHaveBeenCalledWith("auth_begin_system_browser", {
      provider: "google",
      attemptId: "google-attempt",
    });
  });

  it("reports a sign-in an earlier run was quit in the middle of, and refuses anything else", async () => {
    const answers: unknown[] = ["github", null, "evil"];
    const invoke = vi.fn(async () => answers.shift());
    const { bridge } = make(invoke);
    expect(await bridge.interruptedSignIn()).toBe("github");
    expect(await bridge.interruptedSignIn()).toBeNull();
    await expect(bridge.interruptedSignIn()).rejects.toMatchObject({ code: "bad_response" });
    expect(invoke).toHaveBeenCalledWith("auth_interrupted", undefined);
  });

  it("a new GitHub attempt cannot receive a buffered Google callback", async () => {
    const google = { attempt_id: "google-attempt", code: "google", code_verifier: "v" };
    const github = { attempt_id: "github-attempt", code: "github", code_verifier: "v" };
    let held = google;
    const invoke: InvokeFn = async (cmd, args) => {
      if (cmd === "auth_take_callback")
        return args?.attemptId === held.attempt_id || !args ? held : null;
      if (cmd === "auth_begin_system_browser") held = github;
      return null;
    };
    const { bridge, handlers } = make(invoke);
    const got = vi.fn();
    await bridge.onAuthCallback(got, "github-attempt");
    expect(got.mock.calls).toHaveLength(0);
    await bridge.beginSystemBrowserSignIn("github", "github-attempt");
    handlers.get("baoboo:auth-callback")?.(google);
    handlers.get("baoboo:auth-callback")?.(github);
    await vi.waitFor(() => expect(got).toHaveBeenCalledExactlyOnceWith(github));
  });

  it("bootstrap can take a callback the page missed, once", async () => {
    const callback = { code: "held", code_verifier: "v", attempt_id: "attempt" };
    const invoke = vi.fn().mockResolvedValueOnce(callback).mockResolvedValueOnce(null);
    const { bridge } = make(invoke);
    expect(await bridge.takeSignInCallback()).toEqual(callback);
    expect(await bridge.takeSignInCallback()).toBeNull();
    expect(invoke).toHaveBeenCalledWith("auth_take_callback", undefined);
    await expect(make(async () => ({ code: 1 })).bridge.takeSignInCallback()).rejects.toMatchObject(
      {
        code: "bad_response",
      },
    );
  });

  it("the test sign-in is one shell call; the token never comes back to the page", async () => {
    const invoke = vi.fn(async () => null);
    const { bridge } = make(invoke);
    await expect(bridge.testSignIn("ZZTEST-alice", "0123456789abcdef")).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledWith("auth_test_sign_in", {
      name: "ZZTEST-alice",
      secret: "0123456789abcdef",
    });
  });

  it("keeps the session token in the shell's keychain, never anywhere else", async () => {
    const calls: Array<[string, unknown]> = [];
    let stored: string | null = null;
    const { bridge } = make(async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "auth_token_set") stored = (args as { token: string }).token;
      if (cmd === "auth_token_clear") stored = null;
      if (cmd === "auth_token_get") return stored;
      return null;
    });
    expect(await bridge.getSessionToken()).toBeNull();
    await bridge.setSessionToken("tok_123");
    expect(await bridge.getSessionToken()).toBe("tok_123");
    await bridge.clearSessionToken();
    expect(await bridge.getSessionToken()).toBeNull();
    await bridge.cancelSystemBrowserSignIn();
    expect(calls.map((c) => c[0])).toEqual([
      "auth_token_get",
      "auth_token_set",
      "auth_token_get",
      "auth_token_clear",
      "auth_token_get",
      "auth_cancel",
    ]);
    await expect(bridge.setSessionToken("")).rejects.toMatchObject({ code: "invalid_args" });
    const odd = make(async () => 42);
    await expect(odd.bridge.getSessionToken()).rejects.toMatchObject({ code: "bad_response" });
  });

  it("turns shell errors into BridgeError", async () => {
    const { bridge } = make(async () => {
      throw { code: "sidecar_unavailable", message: "Baoboo is not running in the background" };
    });
    await expect(bridge.getStatus()).rejects.toMatchObject({
      name: "BridgeError",
      code: "sidecar_unavailable",
      message: "Baoboo is not running in the background",
    });
    const str = make(async () => {
      throw "command daemon_status not allowed";
    });
    await expect(str.bridge.getStatus()).rejects.toMatchObject({ code: "failed" });
  });
});

describe("bridge events", () => {
  it("delivers validated events and drops malformed ones", async () => {
    const { bridge, handlers } = make();
    const got: unknown[] = [];
    const off = await bridge.onSignInCallbackReady((id) => got.push(id));
    handlers.get("baoboo:auth-callback")?.({ attempt_id: "attempt" });
    handlers.get("baoboo:auth-callback")?.({ code: 1 });
    expect(got).toEqual(["attempt"]);
    off();
    expect(handlers.has("baoboo:auth-callback")).toBe(false);

    const lines: string[] = [];
    await bridge.onPairProgress((l) => lines.push(l));
    handlers.get("baoboo:pair-progress")?.({ line: "Fingerprint: ab" });
    expect(lines).toEqual(["Fingerprint: ab"]);

    const sts: string[] = [];
    await bridge.onStatus((s) => sts.push(s.state));
    handlers.get("baoboo:status")?.(status);
    handlers.get("baoboo:status")?.({ nope: true });
    expect(sts).toEqual(["online"]);
  });
});

describe("feature detection", () => {
  it("is not desktop in a plain browser and yields no bridge", async () => {
    expect(isDesktop({})).toBe(false);
    expect(await getDesktopBridge({})).toBeNull();
  });

  it("is desktop when Tauri internals are present", () => {
    expect(isDesktop({ __TAURI_INTERNALS__: {} })).toBe(true);
  });
});

describe("file previews and sidecar state", () => {
  const ID = "0198A3C2-7b1e-7c3a-9d52-0123456789ab";

  it("builds protocol URLs for file UUIDs only", () => {
    const { bridge } = make();
    expect(bridge.fileUrl(ID)).toBe(`baoboo-file://localhost/${ID.toLowerCase()}`);
    expect(bridge.fileUrl(ID, { thumb: true })).toBe(
      `baoboo-file://localhost/${ID.toLowerCase()}?thumb=1`,
    );
    for (const bad of ["", "../me", `${ID}/x`, "https://evil.com/x.png", `${ID}?a=b`])
      expect(() => bridge.fileUrl(bad)).toThrow(BridgeError);
  });

  it("saves by Baoboo id through one command and validates its reply", async () => {
    const invoke = vi.fn(async () => "notes (2).txt");
    const { bridge } = make(invoke);
    await expect(bridge.saveFile(ID, "notes.txt")).resolves.toBe("notes (2).txt");
    expect(invoke).toHaveBeenLastCalledWith("file_save", {
      id: ID.toLowerCase(),
      filename: "notes.txt",
      kind: "attachment",
    });
    await expect(bridge.saveFile(ID, "baoboo-export.json", "export")).resolves.toBe(
      "notes (2).txt",
    );
    expect(invoke).toHaveBeenLastCalledWith("file_save", {
      id: ID.toLowerCase(),
      filename: "baoboo-export.json",
      kind: "export",
    });
    for (const bad of ["https://example.test/file", `${ID}/x`, ID.replace("-7c3a", "-4c3a")]) {
      await expect(bridge.saveFile(bad, "notes.txt")).rejects.toMatchObject({
        code: "invalid_args",
      });
    }
    expect(invoke).toHaveBeenCalledTimes(2);
    for (const bad of [null, "/Downloads/file", "../file", ".hidden"]) {
      await expect(make(async () => bad).bridge.saveFile(ID, "notes.txt")).rejects.toMatchObject({
        code: "bad_response",
      });
    }
    for (const file of ["build.rs", "capabilities/default.json", "src/lib.rs"]) {
      const source = fs.readFileSync(path.join(here, "../src-tauri", file), "utf8");
      expect(source).toMatch(/file_save|allow-file-save/);
    }
  });

  it("recognizes the old shell's command rejection", async () => {
    for (const message of ["Command file_save not found", "Command file_save not allowed by ACL"]) {
      const { bridge } = make(async () => {
        throw message;
      });
      await expect(bridge.saveFile(ID, "notes.txt")).rejects.toMatchObject({ code: "unsupported" });
    }
  });

  it("uses the platform's own URL shape when given one", () => {
    const b = createBridge(
      async () => null,
      async () => () => {},
      (p, scheme) => `http://${scheme}.localhost/${p}`,
    );
    expect(b.fileUrl(ID)).toBe(`http://baoboo-file.localhost/${ID.toLowerCase()}`);
  });

  it("reads and validates the sidecar state", async () => {
    const { bridge, handlers } = make(async () => "backoff");
    expect(await bridge.getSidecarState()).toBe("backoff");
    await expect(make(async () => "weird").bridge.getSidecarState()).rejects.toMatchObject({
      code: "bad_response",
    });
    const seen: string[] = [];
    await bridge.onSidecarState((s) => seen.push(s));
    handlers.get("baoboo:sidecar-state")?.("running");
    handlers.get("baoboo:sidecar-state")?.("nonsense");
    expect(seen).toEqual(["running"]);
  });
});
