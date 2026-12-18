// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOMAINS, decide, nextStart } from "@baoboo/protocol/ask";
import type { AskFacts } from "@baoboo/protocol/ask";
import * as bridge from "../src/ask-rule/index.js";
import { askRuleOn, ruleOnAsk, ruleOnStart } from "../src/ask-rule/index.js";

const ON = { BAOBOO_ASK_RULE: "1" };
const OFF = {};

afterEach(() => vi.unstubAllGlobals());

function untouchable<T extends object>(): T {
  const fail = (): never => {
    throw new Error("the facts were read while the switch was off");
  };
  return new Proxy({} as T, {
    get: fail,
    has: fail,
    ownKeys: fail,
    getOwnPropertyDescriptor: fail,
  });
}

function sample<T extends object>(domain: { readonly [K in keyof T]-?: readonly T[K][] }): T[] {
  const keys = Object.keys(domain) as (keyof T)[];
  const first = Object.fromEntries(keys.map((k) => [k, domain[k][0]])) as T;
  const out: T[] = [first];
  for (const k of keys) for (const v of domain[k].slice(1)) out.push({ ...first, [k]: v });
  return out;
}

describe("the switch", () => {
  it("is off unless BAOBOO_ASK_RULE is exactly 1", () => {
    expect(askRuleOn({})).toBe(false);
    for (const v of ["", "0", "true", "yes", "on", " 1"])
      expect(askRuleOn({ BAOBOO_ASK_RULE: v })).toBe(false);
    expect(askRuleOn(ON)).toBe(true);
  });

  it("an installed copy never turns it on, whatever the environment says", () => {
    vi.stubGlobal("__BAOBOO_RELEASE__", true);
    expect(askRuleOn(ON)).toBe(false);
    expect(ruleOnAsk(ON, untouchable())).toEqual({ rule: "off" });
  });

  it("an installed copy follows the server: on when it advertises askrule.server.v1, off otherwise", () => {
    vi.stubGlobal("__BAOBOO_RELEASE__", true);
    const server = (caps: string[]) => (c: string) => caps.includes(c);
    expect(askRuleOn(OFF, server(["askrule.server.v1"]))).toBe(true);
    expect(() => ruleOnAsk(OFF, untouchable(), server(["askrule.server.v1"]))).toThrow(
      /facts were read/,
    );
    for (const caps of [[], ["askrule.v1"], ["askrule.server.v2"], ["grants.v1"]]) {
      expect(askRuleOn(OFF, server(caps)), caps.join()).toBe(false);
      expect(ruleOnAsk(OFF, untouchable(), server(caps))).toEqual({ rule: "off" });
    }
    expect(askRuleOn(OFF)).toBe(false);
    const q = { waiting: [], held: [], running: [] };
    expect(ruleOnStart(OFF, q, 0, server([]))).toEqual({ rule: "off" });
    expect(ruleOnStart(OFF, q, 0, server(["askrule.server.v1"])).rule).toBe("on");
  });
});

describe("switch off: the rule is not consulted", () => {
  it("the answer is 'off' and the facts are never looked at", () => {
    expect(ruleOnAsk(OFF, untouchable())).toEqual({ rule: "off" });
  });
  it("the proof itself works: the same facts fail when the switch is on", () => {
    expect(() => ruleOnAsk(ON, untouchable())).toThrow(/facts were read/);
  });
});

describe("switch on: the answer is the one rule's", () => {
  const asks = sample<AskFacts>(DOMAINS.ask);

  it("the same decision as the rule gives the computer, for every value of every fact", () => {
    expect(asks.length).toBeGreaterThan(40);
    for (const f of asks) {
      expect(ruleOnAsk(ON, f)).toEqual({
        rule: "on",
        decision: decide({ ...f, where: "computer" }),
      });
    }
  });

  it("the computer always decides as the computer, whatever a caller passes", () => {
    let differs = 0;
    for (const f of asks) {
      const asServer = decide({ ...f, where: "server" });
      const asComputer = decide({ ...f, where: "computer" });
      if (JSON.stringify(asServer) !== JSON.stringify(asComputer)) differs += 1;
      const forced = { ...f, where: "server", kind: "tie.end" } as unknown as Parameters<
        typeof ruleOnAsk
      >[1];
      expect(ruleOnAsk(ON, forced)).toEqual({ rule: "on", decision: asComputer });
    }
    expect(differs).toBeGreaterThan(0);
  });
});

describe("what the bridge hands out", () => {
  it("the decision about a question and the switch; friendships are decided on the server only", () => {
    const WIRE = [
      "ASK_CANCEL_EVENT",
      "ASK_RULE_CODEX_DEVICE_CAPABILITY",
      "ASK_ID_GATE_DEVICE_CAPABILITY",
      "ASK_ID_REPORT_CAPABILITY",
      "ASK_REPORT_EVERY_MS",
      "ASK_REPORT_FRESH_MS",
      "ASK_RULE_DEVICE_CAPABILITY",
      "ASK_STOPS_CAPABILITY",
      "ASK_RULE_SERVER_CAPABILITY",
      "ASK_RULE_VERSION",
      "ASK_TICKET_HEADER",
      "AskTicketSchema",
      "PERSON_CUT_EVENT",
      "PersonCutPayloadSchema",
      "ticketFromHeader",
    ];
    expect(
      Object.keys(bridge)
        .filter((k) => !WIRE.includes(k))
        .sort(),
    ).toEqual(["askRuleOn", "ruleOnAsk", "ruleOnStart"]);
    expect(
      Object.keys(bridge)
        .filter((k) => WIRE.includes(k))
        .sort(),
    ).toEqual([...WIRE].sort());
    expect([typeof bridge.ASK_REPORT_EVERY_MS, typeof bridge.ASK_REPORT_FRESH_MS]).toEqual([
      "number",
      "number",
    ]);
    expect(bridge.ticketFromHeader("x".repeat(32))).toBe("x".repeat(32));
    expect(bridge.ticketFromHeader(undefined)).toBeNull();
  });

  it("the order at the start is off with the switch off, and on gives the protocol's answer", () => {
    const queue = {
      waiting: [],
      held: [
        { id: "s", cls: "after_friends" as const, n: 0 },
        { id: "f", cls: "first" as const, n: 1 },
      ],
      running: [],
    };
    expect(ruleOnStart(OFF, queue, 2)).toEqual({ rule: "off" });
    expect(ruleOnStart(ON, queue, 2)).toEqual({ rule: "on", decision: nextStart(queue, 2) });
    expect(ruleOnStart(ON, queue, 2)).toEqual({ rule: "on", decision: queue.held[1] });
  });
});
