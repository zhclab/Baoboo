// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WAITING_IN_APP } from "@baoboo/protocol";
import { waitingSentence } from "../src/session-bind/waiting.js";

const root = path.resolve(import.meta.dirname, "../../..");
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|swift)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}
const code = [path.join(root, "apps/daemon/src"), path.join(root, "packages/protocol/src")]
  .flatMap(sources)
  .flatMap((f) =>
    fs
      .readFileSync(f, "utf8")
      .split("\n")
      .map((l, i) => ({ at: `${path.relative(root, f)}:${i + 1}`, l }))
      .filter(({ l }) => !/^\s*(\/\/|\*|\/\*)/.test(l)),
  );

describe("the terminal names the owner's go-ahead like the app", () => {
  it("no owner-facing line says 'your OK' (the conversation's own terminal prompt aside)", () => {
    expect(
      code.filter(({ l }) => /your OK/i.test(l) && !/terminal/i.test(l)).map((c) => c.at),
    ).toEqual([]);
  });
  it("no line calls allowing a friend on this computer 'confirm'", () => {
    expect(
      code.filter(({ l }) => /\bconfirm\b[^"`]*on this computer/i.test(l)).map((c) => c.at),
    ).toEqual([]);
  });
  it("the waiting-friends line says allow, and its command", () => {
    const one = waitingSentence(
      [{ id: "a", name: "Ann", handle: "33334444", since: "t" }],
      (h) => h,
      "darwin",
    );
    expect(one).toMatch(/^1 friend is waiting for you to allow them/);
    expect(one).toMatch(/type: baoboo allow$/);
  });
  it("the pairing line names the request and its Connect button", () => {
    expect(WAITING_IN_APP.device).toBe(
      "Open the connect request in Baoboo. Check that the first two groups match the start of the code above. Then type the full code on the page and click Connect. If they differ, click Not mine.",
    );
  });
});
