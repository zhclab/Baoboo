// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import os from "node:os";
import { describe, expect, it, vi } from "vitest";
import { hidePrivatePaths } from "../src/api/private-paths.js";
import { maskOutgoing } from "../src/api/outgoing.js";

const home = os.userInfo().homedir.replace(/\/+$/, "");

describe("owner paths hidden from friends", () => {
  it("rewrites the OS home folder", () => {
    const t = hidePrivatePaths(`See ${home}/Documents/notes.md for details`);
    expect(t).toBe("See [owner's home]/Documents/notes.md for details");
  });
  it("rewrites the whole controlled home and a 3+ letter name in prose", () => {
    const real = os.userInfo();
    const fixtureHome = ["", "Users", "fixtureowner"].join("/");
    const spy = vi
      .spyOn(os, "userInfo")
      .mockReturnValue({
        ...real,
        username: "fixtureowner",
        homedir: fixtureHome,
      });
    try {
      const out = hidePrivatePaths(`${fixtureHome}/x and fixtureowner said hi`);
      expect(out).not.toContain("fixtureowner");
      expect(out).toBe("[owner's home]/x and the owner said hi");
    } finally {
      spy.mockRestore();
    }
  });
  it("rewrites the short-name home path without changing the same name in ordinary prose", () => {
    const real = os.userInfo();
    const fixtureHome = ["", "Users", "xy"].join("/");
    const spy = vi
      .spyOn(os, "userInfo")
      .mockReturnValue({ ...real, username: "xy", homedir: fixtureHome });
    try {
      expect(hidePrivatePaths(`${fixtureHome}/x and xy said hi`)).toBe(
        "[owner's home]/x and xy said hi",
      );
    } finally {
      spy.mockRestore();
    }
  });
  it("leaves unrelated text alone", () => {
    expect(hidePrivatePaths("plain text /tmp/a.txt")).toBe(
      "plain text /tmp/a.txt",
    );
  });
  it("is applied to chat content only when hidePaths is set", () => {
    const body = { content: `error at ${home}/proj/a.ts` };
    const p = "/v1/conversations/c1/messages";
    const on = maskOutgoing("POST", p, body, { hidePaths: true }) as {
      content: string;
    };
    const off = maskOutgoing("POST", p, body, {}) as { content: string };
    expect(on.content).toBe("error at [owner's home]/proj/a.ts");
    expect(off.content).toContain(home);
  });
});
