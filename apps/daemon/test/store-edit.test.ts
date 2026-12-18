// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const msg = (over: Record<string, unknown>) => ({
  v: 1,
  id: "m1",
  conversation_id: "c1",
  seq: 1,
  sender: { id: "a", kind: "human" },
  type: "text",
  content: "old",
  metadata: {},
  attachments: [],
  mentions: [],
  mention_all: false,
  created_at: "2026-11-17T10:00:00.000Z",
  ...over,
});

describe("Store edit flags", () => {
  it("flags an edit, tells each session once, forgets nothing for another session", () => {
    const d = mkdtempSync(join(tmpdir(), "store-edit-"));
    dirs.push(d);
    const s = new Store(join(d, "s.db"));
    s.upsertMessage(msg({}) as never);
    expect(s.editedUnseen("c1", "s1")).toEqual([]);
    s.upsertMessage(msg({ content: "new", edited_at: "2026-11-17T11:00:00.000Z" }) as never);
    expect(s.editedUnseen("c1", "s1")).toHaveLength(1);
    s.markEditedShown("c1", "s1", [{ id: "m1", edited_at: "2026-11-17T11:00:00.000Z" }]);
    expect(s.editedUnseen("c1", "s1")).toEqual([]);
    expect(s.editedUnseen("c1", "s2")).toHaveLength(1);
    s.upsertMessage(msg({ content: "newer", edited_at: "2026-11-17T12:00:00.000Z" }) as never);
    expect(s.editedUnseen("c1", "s1")).toHaveLength(1);
    s.upsertMessage(msg({ content: "newer", edited_at: "2026-11-17T12:00:00.000Z" }) as never);
    expect(s.editedFlags("c1")).toHaveLength(1);
  });
});
