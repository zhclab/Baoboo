// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { beforeEach, expect, it, vi } from "vitest";
import { chatgptDesktop } from "../src/adapters/apps/chat-apps.js";
import { shareThisConversation } from "../src/commands/share-agent.js";

const deps = vi.hoisted(() => ({
  linux: vi.fn(),
  config: vi.fn(),
  identity: vi.fn(),
  request: vi.fn(),
  close: vi.fn(),
}));
vi.mock("../src/core/config.js", () => ({
  ConfigStore: class {
    load = deps.config;
  },
}));
vi.mock("../src/core/identity-io.js", () => ({
  ContextPool: class {
    get() {
      return { runtime: {} };
    }
    closeAll = deps.close;
  },
}));
vi.mock("../src/commands/app-entry.js", () => ({
  shownCommands: (_env: unknown, line: string) => line,
}));
vi.mock("../src/core/linux-limit.js", () => ({
  isOwnUseOnly: deps.linux,
  ownUseOnlySentence: () => "",
}));
vi.mock("../src/commands/bind.js", () => ({ cliIdentity: deps.identity }));
vi.mock("../src/session-bind/bind-tools.js", () => ({
  HOME_FOLDER_TAIL: "home-folder-fixture",
  requestBind: deps.request,
}));

const actorId = "00000000-0000-7000-8000-000000000011";
const publicId = "48273915";
const mockConfig = (handle: string) =>
  deps.config.mockReturnValue({ agents: [{ actor_id: actorId, handle }] });
const run = async () => {
  const out: string[] = [];
  const code = await shareThisConversation({
    home: "/unused",
    agent: actorId,
    env: {},
    out: (line) => out.push(line),
  });
  return { code, line: out[0] };
};

beforeEach(() => {
  vi.resetAllMocks();
  deps.linux.mockReturnValue(false);
  mockConfig(publicId);
  deps.identity.mockResolvedValue({ session: null });
});

it("gives a copyable public ID in the no-conversation recovery hint", async () => {
  const { code, line } = await run();
  expect(code).toBe(1);
  expect(line).toContain(`baoboo share --ai ${publicId}`);
  expect(line).not.toContain(actorId);
  expect(deps.request).not.toHaveBeenCalled();
});

it("does not print a bad configured handle or internal identifier as a command argument", async () => {
  mockConfig(actorId);
  const { line } = await run();
  expect(line).toContain("baoboo share --ai with the Baoboo ID shown in My AIs");
  expect(line).not.toContain(actorId);
  expect(deps.request).not.toHaveBeenCalled();
});

it("formats the public ID as shown in the product in the waiting receipt", async () => {
  deps.identity.mockResolvedValue({ session: "fixture-thread" });
  deps.request.mockImplementation(async (_runtime, opts) => {
    const now = Date.now();
    opts.notePending({
      request_id: actorId,
      host: "fixture-host",
      workdir: "/fake-project",
      requested_at: new Date(now).toISOString(),
      expires_at: new Date(now + 120_000).toISOString(),
    });
    return { host: "fixture-host", workdir: "/fake-project" };
  });
  const { code, line } = await run();
  expect(code).toBe(0);
  expect(line).toContain("Baoboo ID 4827 3915");
  expect(line).not.toContain(actorId);
});

it("calls an unpaired machine a computer before any share work", async () => {
  deps.config.mockReturnValue({ agents: [] });
  const { code, line } = await run();
  expect(code).toBe(1);
  expect(line).toContain("No AI is connected on this computer. Follow the Terminal setup");
  expect(deps.identity).not.toHaveBeenCalled();
  expect(deps.request).not.toHaveBeenCalled();
});

it("keeps the Linux own-use-only stop before configuration and share work", async () => {
  deps.linux.mockReturnValue(true);
  const { code } = await run();
  expect(code).toBe(1);
  expect(deps.config).not.toHaveBeenCalled();
  expect(deps.identity).not.toHaveBeenCalled();
  expect(deps.request).not.toHaveBeenCalled();
});

it("keeps unavailable ChatGPT desktop guidance independent of the platform", () => {
  expect(chatgptDesktop.unavailable).toBe(true);
  expect(chatgptDesktop.steps).toEqual([
    "This app can't connect to Baoboo in this release. Run `baoboo connect --list` for local options.",
    "If you meant the Codex app, connect it this way instead:\n  baoboo connect codex",
  ]);
});
