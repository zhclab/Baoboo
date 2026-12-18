// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { ApiClient } from "../src/api/client.js";
import { AskTicketBook, THIS_AI_RULE_KEY } from "../src/ask-rule/tickets.js";
import { engineHelloCapabilities } from "../src/ask-rule/computer.js";
import { DEFAULT_CAPABILITIES } from "../src/core/realtime.js";
import { ASK_RULE_SERVER_CAPABILITY } from "@baoboo/protocol/ask/wire";
import { askArgs, askEnv, askRunConfined } from "../src/tasks/ask-claude.js";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import {
  computerAskFacts,
  accessAudienceLines,
  computerWhoMayAsk,
  evaluateOnComputer,
  groupRowsLetIn,
  type ComputerAskInput,
} from "../src/session-bind/grants-audience.js";
import { proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

const ON = { BAOBOO_ASK_RULE: "1" } as NodeJS.ProcessEnv;
const OFF = {} as NodeJS.ProcessEnv;
const NONCE = "A".repeat(16) + "b_-".repeat(5) + "z";
const WAKE = uuidv7();

function kv() {
  const m = new Map<string, string>();
  return {
    m,
    getKv: (k: string) => m.get(k),
    setKv: (k: string, v: string) => void m.set(k, v),
    deleteKv: (k: string) => void m.delete(k),
  };
}

function client(
  book?: AskTicketBook,
  answer: (path: string) => unknown = () => ({}),
  status: (path: string) => number = () => 200,
) {
  const sent: Array<{ method: string; path: string; ticket: string | null }> = [];
  const api = new ApiClient({
    baseUrl: "http://server.invalid",
    tokens: {
      getToken: async () => ({ accessToken: "t", expiresAt: Date.now() + 60_000 }),
    } as never,
    fetch: (async (u: URL, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      sent.push({
        method: String(init.method),
        path: new URL(u).pathname,
        ticket: h["baoboo-ask-ticket"] ?? null,
      });
      const st = status(new URL(u).pathname);
      const body =
        st < 400
          ? answer(new URL(u).pathname)
          : { error: { code: "conflict", message: "no", retryable: st >= 500 } };
      return new Response(JSON.stringify(body), {
        status: st,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch,
  });
  if (book) api.setAskTickets(book);
  return { api, sent };
}

describe("the question's ticket (DESIGN 6.4)", () => {
  expect(NONCE).toMatch(/^[A-Za-z0-9_-]{32}$/);
  const tickets = (store: { m: Map<string, string> }) =>
    [...store.m.keys()].filter((k) => k.startsWith("ask_ticket:"));
  const claimAnswer = (p: string) => (p.endsWith("/claim") ? { ask_ticket: { nonce: NONCE } } : {});

  it("learned from the claim, given back on start, renewal, result and the reply post, and never on a release", async () => {
    const store = kv();
    const { api, sent } = client(new AskTicketBook(store), claimAnswer);
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    expect(store.m.get(`ask_ticket:${WAKE}`)).toBe(NONCE);
    expect(store.m.get(THIS_AI_RULE_KEY)).toBe("new");
    for (const verb of ["status", "renew", "report"])
      await api.request("POST", `/v1/wakes/${WAKE}/${verb}`, { body: {} });
    await api.request("POST", `/v1/conversations/${uuidv7()}/messages`, {
      body: { body: "hi", wake_id: WAKE },
    });
    await api.request("POST", `/v1/wakes/${WAKE}/done`, { body: {} });
    const ticketOf = (p: string) => sent.filter((s) => s.path.endsWith(p)).map((s) => s.ticket);
    expect(ticketOf("/claim")).toEqual([null]);
    for (const verb of ["status", "renew", "report", "done"])
      expect(ticketOf(`/${verb}`)).toEqual([NONCE]);
    expect(ticketOf("/messages")).toEqual([NONCE]);
    expect(tickets(store).length).toBe(0);
  });

  it("a release gives the question back with no ticket and forgets it; another question's calls carry none", async () => {
    const store = kv();
    const { api, sent } = client(new AskTicketBook(store), claimAnswer);
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    const other = uuidv7();
    await api.request("POST", `/v1/wakes/${other}/status`, { body: {} });
    await api.request("POST", `/v1/conversations/${uuidv7()}/messages`, { body: { body: "x" } });
    await api.request("GET", `/v1/wakes/${WAKE}/status`);
    await api.request("POST", `/v1/wakes/${WAKE}/release`, { body: {} });
    expect(sent.slice(1).map((s) => s.ticket)).toEqual([null, null, null, null]);
    expect(tickets(store).length).toBe(0);
  });

  it("a claim with no ticket (the old rule) drops a stale one for the same question", async () => {
    const store = kv();
    store.setKv(`ask_ticket:${WAKE}`, NONCE);
    const { api, sent } = client(new AskTicketBook(store));
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    await api.request("POST", `/v1/wakes/${WAKE}/status`, { body: {} });
    expect(tickets(store).length).toBe(0);
    expect(store.m.get(THIS_AI_RULE_KEY)).toBe("old");
    expect(sent[1]!.ticket).toBeNull();
  });

  it("a ticket in the wrong form is not learned", async () => {
    const store = kv();
    const { api } = client(new AskTicketBook(store), (p) =>
      p.endsWith("/claim") ? { ask_ticket: { nonce: "short" } } : {},
    );
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    expect(tickets(store).length).toBe(0);
  });

  it("an end the server will never take (404, 409 on done or release) drops the ticket", async () => {
    for (const [verb, st] of [
      ["done", 409],
      ["done", 404],
      ["release", 409],
      ["release", 404],
    ] as const) {
      const store = kv();
      const { api } = client(new AskTicketBook(store), claimAnswer, (p) =>
        p.endsWith(`/${verb}`) ? st : 200,
      );
      await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
      expect(tickets(store).length).toBe(1);
      await expect(
        api.request("POST", `/v1/wakes/${WAKE}/${verb}`, { body: {}, maxRetries: 0 }),
      ).rejects.toMatchObject({ status: st });
      expect(tickets(store).length, `${verb} ${st}`).toBe(0);
    }
  });

  it("a refusal the computer retries later, or of a call that does not end the question, keeps the ticket", async () => {
    for (const [verb, st] of [
      ["done", 400],
      ["done", 503],
      ["status", 409],
      ["renew", 404],
      ["report", 409],
    ] as const) {
      const store = kv();
      const { api, sent } = client(new AskTicketBook(store), claimAnswer, (p) =>
        p.endsWith(`/${verb}`) ? st : 200,
      );
      await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
      await expect(
        api.request("POST", `/v1/wakes/${WAKE}/${verb}`, { body: {}, maxRetries: 0 }),
      ).rejects.toMatchObject({ status: st });
      expect(store.getKv(`ask_ticket:${WAKE}`), `${verb} ${st}`).toBe(NONCE);
      expect(sent.at(-1)!.ticket).toBe(NONCE);
    }
  });

  it("a cancelled question's ticket is forgotten, and only that one's", async () => {
    const store = kv();
    const other = uuidv7();
    const { api } = client(new AskTicketBook(store), claimAnswer);
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    await api.request("POST", `/v1/wakes/${other}/claim`, { body: {} });
    api.forgetAskTicket(WAKE);
    expect(tickets(store)).toEqual([`ask_ticket:${other}`]);
  });

  it("switch off (no book installed): a refused end and a cancel change nothing and throw nothing else", async () => {
    const { api, sent } = client(undefined, claimAnswer, (p) => (p.endsWith("/done") ? 409 : 200));
    await expect(
      api.request("POST", `/v1/wakes/${WAKE}/done`, { body: {}, maxRetries: 0 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(() => api.forgetAskTicket(WAKE)).not.toThrow();
    expect(sent.map((s) => s.ticket)).toEqual([null]);
  });

  it("switch off (no book installed): no call carries a ticket and nothing is learned", async () => {
    const { api, sent } = client(undefined, claimAnswer);
    await api.request("POST", `/v1/wakes/${WAKE}/claim`, { body: {} });
    await api.request("POST", `/v1/wakes/${WAKE}/status`, { body: {} });
    expect(sent.map((s) => s.ticket)).toEqual([null, null]);
  });
});

describe("the confined Ask capability", () => {
  it("this program's own Ask launcher is confined", () => {
    expect(askRunConfined()).toBe(true);
  });

  it("a launcher that skips a check, adds a tool, a folder or a second config, or passes a key on, is not", () => {
    const add =
      (...extra: string[]) =>
      (a: Parameters<typeof askArgs>[0]) => [...askArgs(a), ...extra];
    expect(askRunConfined(add("--dangerously-skip-permissions"))).toBe(false);
    expect(askRunConfined(add("--add-dir", "/"))).toBe(false);
    expect(askRunConfined(add("--allowedTools", "Bash"))).toBe(false);
    expect(askRunConfined(add("--mcp-config", "/other.json"))).toBe(false);
    expect(
      askRunConfined((a) =>
        askArgs(a).map((x) => (x === "Read,Grep,Glob" ? "Read,Grep,Glob,Bash" : x)),
      ),
    ).toBe(false);
    expect(askRunConfined((a) => askArgs(a).filter((x) => x !== "--restricted"))).toBe(false);
    expect(askRunConfined(askArgs, (b) => ({ ...askEnv(b), BAOBOO_TOKEN: "x" }))).toBe(false);
    expect(askRunConfined(askArgs, (b) => ({ ...askEnv(b), ANTHROPIC_API_KEY: "x" }))).toBe(false);
  });

  it("the hello declares it whenever the Ask run is confined, release builds included; not confined, the default list", () => {
    vi.stubGlobal("__BAOBOO_RELEASE__", true);
    expect(engineHelloCapabilities(OFF)).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
    ]);
    expect(engineHelloCapabilities(ON)).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
    ]);
    const claudeOpen = { claude: () => false, codex: () => true };
    const codexOpen = { claude: () => true, codex: () => false };
    expect(engineHelloCapabilities(OFF, claudeOpen)).toBeUndefined();
    expect(engineHelloCapabilities(ON, claudeOpen)).toBeUndefined();
    expect(engineHelloCapabilities(OFF, codexOpen)).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
    ]);
    expect(engineHelloCapabilities(ON, codexOpen)).toEqual([
      ...DEFAULT_CAPABILITIES,
      "askrule.v1",
      "idgate.v1",
    ]);
    expect(DEFAULT_CAPABILITIES).not.toContain("askrule.v1");
    vi.unstubAllGlobals();
  });
});

const GROUP = uuidv7();
const OTHER_GROUP = uuidv7();
const DM = uuidv7();
const STRANGER = uuidv7();

let rig: GrantRig;
let store: GrantStore;
beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
});
afterEach(() => rig.cleanup());

async function open(add: Parameters<typeof proposeAudiences>[2]) {
  if (add.friends && add.groups?.length) {
    await open({ groups: add.groups });
    return open({ friends: true });
  }
  const r = await approveProposal({
    store,
    proposal: proposeAudiences(store.read(), rig.inst, add)!,
    channel: rig.channel,
    deviceKey: rig.device,
    keyDir: rig.keyDir,
    hints: rig.hints,
  });
  expect(r.result).toBe("allowed");
}
const rowOf = (kind: "group" | "friends") =>
  store.read().effective!.audiences.find((r) => r.kind === kind)!.audience_id;

const input = (o: Partial<ComputerAskInput> = {}): ComputerAskInput => ({
  sender: { id: STRANGER, type: "human" },
  conversation_id: GROUP,
  conversation_type: "group",
  project_dir: rig.project,
  host_levels: ALL_SUPPORTED,
  only_confirmed: false,
  group_stopped: false,
  ...o,
});
const onComputer = (o: Partial<ComputerAskInput> = {}, env = ON) =>
  evaluateOnComputer(env, store.read(), input(o));

describe("decide where:'computer' (DESIGN 5.1)", () => {
  it("switch off: the computer's check is not used (the old check decides, unchanged)", async () => {
    await open({ friends: true });
    expect(onComputer({}, OFF)).toBeUndefined();
  });

  it("shared with a live friends row: anyone the app sent asks read-only, at Ask, no network, charged to themself", async () => {
    await open({ friends: true });
    for (const conv of [{}, { conversation_id: DM, conversation_type: "dm" as const }])
      expect(onComputer(conv)).toMatchObject({
        ok: true,
        level: "ask",
        tool_network: false,
        budget: "heavy",
        charged_actors: [STRANGER],
      });
    expect(onComputer({ budget: "light" })).toMatchObject({ ok: true, budget: "light" });
  });

  it("an AI's question is charged to the AI and the person it carries", async () => {
    await open({ friends: true });
    const ai = uuidv7();
    expect(
      onComputer({ sender: { id: ai, type: "agent" }, origin_human_id: STRANGER }),
    ).toMatchObject({ ok: true, charged_actors: [ai, STRANGER] });
  });

  it("DESIGN 5.3: no document here: not shared, nobody but the owner (T7.2)", () => {
    expect(store.read().state).toBe("missing");
    expect(onComputer()).toMatchObject({ ok: false, reason: "sharing_stopped" });
    expect(computerAskFacts(undefined, input()).facts).toMatchObject({
      sharing: false,
      stops: "missing",
    });
  });

  it("T7.3: a stop list this computer cannot trust (damaged, rolled back): nobody but the owner", () => {
    for (const state of ["damaged", "rolled_back"] as const) {
      const view = { state, log_seq: 0 } as never;
      expect(computerAskFacts(view, input()).facts).toMatchObject({
        sharing: true,
        stops: "stale",
      });
      expect(evaluateOnComputer(ON, view, input())).toMatchObject({
        ok: false,
        reason: "grant_store_unavailable",
      });
    }
  });

  it("T7.2: sharing stopped here", async () => {
    await open({ friends: true });
    expect(store.narrow(rig.device, { kind: "stop" }).ok).toBe(true);
    expect(onComputer()).toMatchObject({ ok: false, reason: "sharing_stopped" });
  });

  it("T7.4: a person removed here is stopped whatever row they came by", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    expect(
      store.narrow(rig.device, {
        kind: "audience_exclude",
        actor_id: STRANGER,
        baoboo_id: "12345678",
      }).ok,
    ).toBe(true);
    expect(onComputer()).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(onComputer({ conversation_id: DM, conversation_type: "dm" })).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      onComputer({ sender: { id: uuidv7(), type: "agent" }, origin_human_id: STRANGER }),
    ).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  it("T7.4: a group stopped here (its row's audience_off) refuses in that group only", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    expect(store.narrow(rig.device, { kind: "audience_off", audience_id: rowOf("group") }).ok).toBe(
      true,
    );
    expect(onComputer()).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(onComputer({ conversation_id: OTHER_GROUP })).toMatchObject({ ok: true });
  });

  it("T7.4: the window's Stop of a group refuses there", async () => {
    await open({ friends: true });
    expect(onComputer({ group_stopped: true })).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(
      onComputer({ group_stopped: true, conversation_id: DM, conversation_type: "dm" }),
    ).toMatchObject({ ok: true });
  });

  it("T7.5: 'Only people I confirm': a confirmed person asks under their row, anyone else waits for the owner", async () => {
    await open({ friends: true });
    const ann = person("Ann", "12345678");
    const id = await rig.add([ann]);
    expect(id).toBeTruthy();
    expect(onComputer({ only_confirmed: true })).toMatchObject({ ok: false, reason: "no_grant" });
    const g = store.read().effective!.grants.find((x) => x.grantee === ann.actor_id)!;
    expect(
      onComputer({ only_confirmed: true, sender: { id: ann.actor_id, type: "human" } }),
    ).toMatchObject({ ok: true, level: "ask", grants: [{ grant_id: g.grant_id, rev: g.rev }] });
  });

  it("DESIGN 5.3: a group row alone lets nobody in; without a live friends row only confirmed people ask", async () => {
    await open({ groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    expect(onComputer()).toMatchObject({ ok: false, reason: "no_grant" });
    const ann = person("Ann", "23456789");
    await rig.add([ann]);
    expect(onComputer({ sender: { id: ann.actor_id, type: "human" } })).toMatchObject({ ok: true });
  });

  it("DESIGN 5.3: the friends row stopped here falls back to confirmed people only", async () => {
    await open({ friends: true });
    expect(onComputer()).toMatchObject({ ok: true });
    expect(
      store.narrow(rig.device, { kind: "audience_off", audience_id: rowOf("friends") }).ok,
    ).toBe(true);
    expect(onComputer()).toMatchObject({ ok: false, reason: "no_grant" });
  });

  it("only in the shared project, only where Ask runs, and never against the server's 'not allowed'", async () => {
    await open({ friends: true });
    expect(onComputer({ project_dir: "/somewhere/else" })).toMatchObject({
      ok: false,
      reason: "scope_mismatch",
    });
    expect(
      onComputer({ host_levels: { ...ALL_SUPPORTED, ask: { state: "unsupported" } } as never }),
    ).toMatchObject({ ok: false, reason: "level_unsupported" });
    expect(onComputer({ allowed: false })).toMatchObject({ ok: false, reason: "not_allowed" });
  });
});

describe("baoboo access: who may ask, as the computer decides it", () => {
  it("a group row lets its members in under the old rule only", () => {
    expect(groupRowsLetIn(OFF)).toBe(true);
    expect(groupRowsLetIn(ON)).toBe(false);
  });

  it("a group row lets nobody in when the server says the new rule is on, with no local switch", () => {
    expect(groupRowsLetIn(OFF, (c) => c === ASK_RULE_SERVER_CAPABILITY)).toBe(false);
    expect(groupRowsLetIn(OFF, () => false)).toBe(true);
  });

  it("switch off: the listing is the old one", async () => {
    await open({ friends: true });
    expect(computerWhoMayAsk(OFF, store.read())).toBeUndefined();
  });

  it("a live friends row: the app decides; a group row is not listed as letting anyone in", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    const lines = computerWhoMayAsk(ON, store.read())!;
    expect(lines[0]).toMatch(/^Friends approval · Ask, read-only/);
    expect(lines.join("\n")).not.toMatch(/Everyone in/);
  });

  it("the computer's own stops are listed: a person removed, a group stopped", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    store.narrow(rig.device, {
      kind: "audience_exclude",
      actor_id: STRANGER,
      baoboo_id: "12345678",
    });
    store.narrow(rig.device, { kind: "audience_off", audience_id: rowOf("group") });
    expect(computerWhoMayAsk(ON, store.read())).toEqual([
      expect.stringMatching(/^Friends approval/),
      "Stopped on this computer: 12345678",
      'Stopped on this computer: the group "Project chat"',
    ]);
  });

  it("no friends row: only the people listed", async () => {
    await open({ groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    expect(computerWhoMayAsk(ON, store.read())).toEqual([
      "Anyone other than you needs an approval listed above to ask on this computer.",
    ]);
  });

  it("user-facing words stay plain", async () => {
    await open({ friends: true });
    const text = (computerWhoMayAsk(ON, store.read()) ?? []).join("\n");
    expect(text).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
  });
});

describe("baoboo access: which rule applies is not guessed from the local switch", () => {
  it("switch on: the new rule's lines under the page check, the old rule's lines under the other", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    const lines = accessAudienceLines(ON, store.read());
    expect(lines[0]).toBe(
      "If this AI's page in the Baoboo app shows “Who can ask”, that setting decides, and this computer adds:",
    );
    expect(lines[1]).toMatch(/^ {2}Friends approval · Ask, read-only/);
    const at = lines.indexOf(
      "If the page doesn't show it yet, this AI still uses the old setting:",
    );
    expect(at).toBeGreaterThan(1);
    expect(lines.slice(at + 1).join("\n")).toMatch(/Everyone in "Project chat" · Ask/);
    expect(lines.slice(at + 1).join("\n")).toMatch(/Friends of this AI · Ask/);
  });

  it("switch off: the old listing alone, as before", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    const lines = accessAudienceLines(OFF, store.read());
    expect(lines.join("\n")).not.toMatch(/Who can ask|Friends approval/);
    expect(lines.some((l) => l.startsWith('Everyone in "Project chat" · Ask.'))).toBe(true);
    expect(lines.some((l) => l.startsWith("Friends of this AI · Ask."))).toBe(true);
  });

  it("the earlier change's plain Everyone sentence is in the old rule's group line, switch off and on", async () => {
    await open({ friends: true, groups: [{ conversation_id: GROUP, name: "Project chat" }] });
    for (const env of [OFF, ON]) {
      const group = accessAudienceLines(env, store.read()).find((l) =>
        l.includes('Everyone in "Project chat" · Ask.'),
      );
      expect(group).toContain("Someone you don't know");
      expect(group).toContain("stop-group");
    }
  });
});
