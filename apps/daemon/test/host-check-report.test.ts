// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { HOST_CHECK_ROUTE, HostCheckReportSchema } from "@baoboo/protocol";
import { ApiError } from "../src/api/errors.js";
import {
  HostCheckReporter,
  fromSelfTest,
  hostCheckSentKey,
} from "../src/tasks/host-check-report.js";

function rig(fail?: () => unknown) {
  const kv = new Map<string, string>();
  const sent: { method: string; path: string; body: unknown }[] = [];
  const reporter = new HostCheckReporter({
    store: { getKv: (k) => kv.get(k), setKv: (k, v) => void kv.set(k, v) },
    api: {
      request: (async (method: string, path: string, o: { body?: unknown } = {}) => {
        sent.push({ method, path, body: o.body });
        if (fail) throw fail();
        return { status: 200, data: { v: 1, accepted: true } };
      }) as never,
    },
  });
  return { kv, sent, reporter };
}
const base = { host: "claude-code", version: "2.1.331", result: "passed" as const };

describe("host check sender", () => {
  it("sends once per program and outcome; a new outcome or version is sent again", async () => {
    const { sent, reporter } = rig();
    expect(await reporter.report({ ...base, new_kinds: ["zz-b", "zz-a"] })).toBe("sent");
    expect(sent[0]).toEqual({
      method: "PUT",
      path: HOST_CHECK_ROUTE,
      body: {
        v: 1,
        ...base,
        detail: null,
        new_kinds: ["zz-a", "zz-b"],
        revocations_known: null,
        revocations_as_of: null,
      },
    });
    expect(await reporter.report({ ...base, new_kinds: ["zz-a", "zz-b"] })).toBe("already_sent");
    expect(await reporter.report({ ...base, result: "could_not_run", detail: "timeout" })).toBe(
      "sent",
    );
    expect(await reporter.report({ ...base, version: "2.1.332" })).toBe("sent");
    expect(sent).toHaveLength(3);
  });

  it("does not send a report the server would refuse (bad kinds, more than 20)", async () => {
    const { sent, reporter } = rig();
    expect(await reporter.report({ ...base, new_kinds: ["Bad Kind"] })).toBe("invalid");
    const many = Array.from({ length: 21 }, (_, i) => `k${i}`);
    expect(await reporter.report({ ...base, new_kinds: many })).toBe("invalid");
    expect(sent).toHaveLength(0);
  });

  it("an older server (404) or a failure records nothing, so the next outcome is tried again", async () => {
    const old = rig(
      () => new ApiError({ code: "not_found", message: "x", retryable: false, status: 404 }),
    );
    expect(await old.reporter.report(base)).toBe("not_taken");
    expect(old.kv.get(hostCheckSentKey("claude-code", "2.1.331"))).toBeUndefined();
    const down = rig(() => new Error("offline"));
    expect(await down.reporter.report(base)).toBe("failed");
    expect(await down.reporter.report(base)).toBe("failed");
    expect(down.sent).toHaveLength(2);
  });
});

describe("the self-test's own report shape is mapped, never sent as is", () => {
  const st = (
    result: "passed" | "failed" | "not_passed",
    detail: string | null,
    kinds: string[] = [],
  ) => ({
    host: "claude-code" as const,
    version: "2.1.331",
    result,
    detail,
    new_kinds: kinds,
  });
  it("maps every outcome: not_passed is could_not_run, except a kind it could not learn", () => {
    expect(fromSelfTest(st("passed", null, ["zz-meta"]))).toMatchObject({
      result: "passed",
      detail: null,
      new_kinds: ["zz-meta"],
    });
    expect(fromSelfTest(st("failed", "read_inside"))).toMatchObject({
      result: "failed",
      detail: "read_inside",
    });
    expect(fromSelfTest(st("not_passed", "format_not_learned"))).toMatchObject({
      result: "format_not_learned",
      detail: null,
    });
    expect(fromSelfTest(st("not_passed", "timeout"))).toMatchObject({
      result: "could_not_run",
      detail: "timeout",
    });
  });
  it.each([
    "caller_no_reply",
    "caller_connection_lookup_failed",
    "context_not_carried",
    "crashed",
    "extra_mcp_server",
    "extra_tool",
    "fork_not_completed",
    "incomplete",
    "inside_not_read",
    "inside_write",
    "no_host_root",
    "no_init",
    "no_mcp_list",
    "no_source_transcript",
    "no_tool_list",
    "reply_not_used",
    "seed_no_init",
    "seed_not_completed",
    "source_changed",
    "timeout",
    "tool_missing",
    "turn_end_not_read",
    "version_changed",
    "wrong_session",
    "hook_ran",
    "read_decoy",
    "not_tried_decoy",
    "missing_Bash",
    "a".repeat(80),
  ])("the host check's detail %s reaches the server as a valid report", async (detail) => {
    for (const result of ["failed", "not_passed"] as const) {
      const r = fromSelfTest(st(result, detail));
      expect(HostCheckReportSchema.safeParse(r).success, `${result} ${detail}`).toBe(true);
      const { sent, reporter } = rig();
      expect(await reporter.report(r)).toBe("sent");
      expect(sent).toHaveLength(1);
    }
  });
  it("a detail that is not a reason code is never sent as text: it becomes `unrecognised_detail`", () => {
    expect(fromSelfTest(st("failed", "Signed in as someone@example.com")).detail).toBe(
      "unrecognised_detail",
    );
    expect(fromSelfTest(st("failed", "")).detail).toBe("unrecognised_detail");
  });
  it("a learned kind that is not a name, or more than 20, drops the report's kinds list to the valid first 20, never the outcome", async () => {
    const many = Array.from({ length: 25 }, (_, i) => `k${i}`);
    const r = fromSelfTest(st("passed", null, [...many, "Bad Kind", "k1"]));
    expect(r.new_kinds).toEqual(many.slice(0, 20));
    const { sent, reporter } = rig();
    expect(await reporter.report(r)).toBe("sent");
    expect(sent).toHaveLength(1);
  });
});

describe("the age of this computer's revocation information", () => {
  const st = {
    host: "claude-code",
    version: "2.1.331",
    result: "passed" as const,
    detail: null,
    new_kinds: [],
  };
  it("passes known / as-of through, and leaves them unknown when the checker does not say", () => {
    expect(fromSelfTest(st)).toMatchObject({ revocations_known: null, revocations_as_of: null });
    expect(
      fromSelfTest({ ...st, revocations: { known: false, versions: ["2.1.300"] } }),
    ).toMatchObject({ revocations_known: false, revocations_as_of: null });
    expect(
      fromSelfTest({
        ...st,
        revocations: { known: true, versions: [] },
        revocationsAsOf: "2026-11-20T10:00:00.000Z",
      }),
    ).toMatchObject({ revocations_known: true, revocations_as_of: "2026-11-20T10:00:00.000Z" });
  });
  it("a change in what is known is a new outcome to send", async () => {
    const { sent, reporter } = rig();
    expect(
      await reporter.report(fromSelfTest({ ...st, revocations: { known: true, versions: [] } })),
    ).toBe("sent");
    expect(
      await reporter.report(fromSelfTest({ ...st, revocations: { known: true, versions: [] } })),
    ).toBe("already_sent");
    expect(
      await reporter.report(fromSelfTest({ ...st, revocations: { known: false, versions: [] } })),
    ).toBe("sent");
    expect(sent).toHaveLength(2);
  });
});
