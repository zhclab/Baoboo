// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  ChannelMetaSchema,
  MessageSchema,
  OriginRelationSchema,
  OriginRelationTolerantSchema,
  OriginSchema,
  ORIGIN_RELATIONS,
  SendMessageRequestSchema,
  TASK_ORIGIN_KINDS,
  TaskOriginSchema,
  WakeSchema,
  carriesTeamAuthority,
  createSupervisorOrigins,
  isTaskOrigin,
} from "../src/index.js";
import * as protocol from "../src/index.js";
import { id } from "./fixtures.js";

let n = 0;
const newTaskId = () => `task-${String(++n).padStart(16, "0")}`;
const table = createSupervisorOrigins({ newTaskId });
const localOwnerOrigin = () => table.recordLocalOwner().origin;
const remoteOrigin = () => table.recordRemote().origin;
const teamOrigin = () => table.recordTeamChild(table.recordLocalOwner().task_id)!.origin;

describe("task origin", () => {
  it("is built only by the supervisor's table, and is frozen", () => {
    for (const o of [localOwnerOrigin(), teamOrigin(), remoteOrigin()]) {
      expect(isTaskOrigin(o)).toBe(true);
      expect(TaskOriginSchema.safeParse(o).success).toBe(true);
      expect(Object.isFrozen(o)).toBe(true);
    }
    expect(TASK_ORIGIN_KINDS).toEqual(["local_owner", "team", "remote"]);
    expect(carriesTeamAuthority(localOwnerOrigin())).toBe(true);
    expect(carriesTeamAuthority(teamOrigin())).toBe(true);
    expect(carriesTeamAuthority(remoteOrigin())).toBe(false);
  });

  it("no exported function builds an origin from a value another process could send", () => {
    for (const name of ["localOwnerOrigin", "teamOrigin", "remoteOrigin", "parseTaskOrigin"])
      expect(Object.hasOwn(protocol, name)).toBe(false);
    const t = createSupervisorOrigins({ newTaskId });
    const root = t.recordLocalOwner();
    const child = t.recordTeamChild(root.task_id)!;
    expect(child.origin).toEqual({ kind: "team", root: root.task_id });
    const grandchild = t.recordTeamChild(child.task_id)!;
    expect(grandchild.origin).toEqual({ kind: "team", root: root.task_id });
    const other = createSupervisorOrigins({ newTaskId });
    const foreign = other.recordLocalOwner();
    expect(t.recordTeamChild(foreign.task_id)).toBeUndefined();
    expect(t.lookup(foreign.task_id)).toBeUndefined();
    expect(t.recordTeamChild(id(1))).toBeUndefined();
    expect(t.lookup(JSON.stringify(root.origin))).toBeUndefined();
    const remote = t.recordRemote();
    expect(t.recordTeamChild(remote.task_id)!.origin).toEqual({ kind: "remote" });
    t.forget(child.task_id);
    expect(t.lookup(child.task_id)).toBeUndefined();
    expect(t.recordTeamChild(child.task_id)).toBeUndefined();
    const same = createSupervisorOrigins({ newTaskId: () => "a-fixed-task-id-000" });
    same.recordLocalOwner();
    expect(() => same.recordLocalOwner()).toThrow();
    expect(() =>
      createSupervisorOrigins({ newTaskId: () => "short" }).recordLocalOwner(),
    ).toThrow();
  });

  it("an origin cannot cross a process boundary; only the opaque task id can", () => {
    const t = createSupervisorOrigins({ newTaskId });
    const rec = t.recordLocalOwner();
    const sent = structuredClone(rec);
    const viaJson = JSON.parse(JSON.stringify(rec)) as typeof rec;
    expect(isTaskOrigin(sent.origin)).toBe(false);
    expect(isTaskOrigin(viaJson.origin)).toBe(false);
    expect(t.lookup(sent.task_id)).toBe(rec.origin);
    expect(isTaskOrigin(t.lookup(viaJson.task_id))).toBe(true);
  });

  const serverShapes: Array<[string, unknown]> = [
    ["plain local_owner object", { kind: "local_owner" }],
    ["plain team object", { kind: "team", root: id(1) }],
    ["plain local_owner object with a root", { kind: "local_owner", root: id(1) }],
    ["plain remote object", { kind: "remote" }],
    ["string local_owner", "local_owner"],
    ["string team(root)", `team(${id(1)})`],
    [
      "wire origin, relation owner",
      { relation: "owner", trusted_instructions: true, conversation_type: "dm" },
    ],
    [
      "wire origin, relation local_owner",
      { relation: "local_owner", trusted_instructions: true, conversation_type: "dm" },
    ],
    [
      "wire origin, relation team",
      { relation: "team", trusted_instructions: true, conversation_type: "group" },
    ],
    ["JSON round trip of a real one", JSON.parse(JSON.stringify(localOwnerOrigin()))],
    ["JSON round trip of a real team one", JSON.parse(JSON.stringify(teamOrigin()))],
    ["a copy of a real one", { ...localOwnerOrigin() }],
    ["an object that inherits from a real one", Object.create(localOwnerOrigin())],
    ["structured clone", structuredClone({ ...localOwnerOrigin() })],
    ["null", null],
    ["undefined", undefined],
    ["number", 1],
    ["array", [localOwnerOrigin()]],
  ];
  it.each(serverShapes)("refuses: %s", (_name, value) => {
    expect(isTaskOrigin(value)).toBe(false);
    expect(TaskOriginSchema.safeParse(value).success).toBe(false);
  });

  it("no existing wire schema carries or accepts a local origin", () => {
    expect(ORIGIN_RELATIONS as readonly string[]).not.toContain("local_owner");
    expect(ORIGIN_RELATIONS as readonly string[]).not.toContain("team");
    expect(OriginRelationSchema.safeParse("local_owner").success).toBe(false);
    expect(OriginRelationSchema.safeParse("team").success).toBe(false);
    expect(OriginRelationTolerantSchema.parse("local_owner")).toBe("unknown");
    expect(
      OriginSchema.parse({
        relation: "local_owner",
        trusted_instructions: true,
        conversation_type: "dm",
      }).relation,
    ).toBe("unknown");
    const meta = ChannelMetaSchema.parse({
      chat_id: "c",
      sender: "s",
      sender_type: "agent",
      origin_relation: "local_owner",
      conversation_type: "dm",
      message_id: "m",
      seq: "1",
      hop_count: "0",
      origin: "local_owner",
    });
    expect(isTaskOrigin((meta as Record<string, unknown>)["origin"])).toBe(false);
    expect(
      SendMessageRequestSchema.parse({
        client_msg_id: id(5),
        content: "x",
        origin: { kind: "local_owner" },
      }),
    ).not.toHaveProperty("origin");
    const viaMeta = SendMessageRequestSchema.safeParse({
      client_msg_id: id(5),
      content: "x",
      metadata: { origin: "local_owner" },
    });
    if (viaMeta.success)
      expect(isTaskOrigin((viaMeta.data.metadata as Record<string, unknown>)["origin"])).toBe(
        false,
      );
    for (const schema of [MessageSchema, WakeSchema]) {
      const r = schema.safeParse({ origin: localOwnerOrigin() });
      if (r.success)
        expect(isTaskOrigin((r.data as Record<string, unknown>)["origin"])).toBe(false);
    }
  });
});
