// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import * as hostPaths from "../src/core/host-paths.js";
import { hidePrivatePaths } from "../src/api/private-paths.js";

afterEach(() => vi.restoreAllMocks());
const homeFor = (name: string) => ["", "Users", name].join("/");
const as = (name: string, home = homeFor(name)): void => {
  vi.spyOn(hostPaths, "accountUserName").mockReturnValue(name);
  vi.spyOn(hostPaths, "accountHome").mockReturnValue(home);
  vi.spyOn(hostPaths, "userHome").mockReturnValue(home);
};
const H = "[owner's home]";

describe("the owner's home path is hidden whatever the name's length; nothing else is touched", () => {
  for (const name of ["q", "qx", "quincy-longname"]) {
    it(`login "${name}": every path form of the home goes`, () => {
      as(name);
      expect(hidePrivatePaths(`see /Users/${name}/Documents/a.md`)).toBe(`see ${H}/Documents/a.md`);
      expect(hidePrivatePaths(`at /home/${name}/x.`)).toBe(`at ${H}/x.`);
      expect(hidePrivatePaths(`C:\\Users\\${name}\\x`)).toBe(`${H}\\x`);
      expect(hidePrivatePaths(`file:///Users/${name}/a.txt`)).toBe(`file://${H}/a.txt`);
      expect(hidePrivatePaths(`open ~${name}/x`)).toBe(`open ${H}/x`);
      expect(hidePrivatePaths(`"/USERS/${name.toUpperCase()}/x"`)).toBe(`"${H}/x"`);
    });
  }
  it("a Windows home written with forward slashes and in a file URL", () => {
    as("qx", "C:\\Users\\qx");
    const win = ["C:", "Users", "qx"].join("/");
    expect(hidePrivatePaths(`${win}/x and file:///${win}/y`)).toBe(`${H}/x and file:///${H}/y`);
  });
  it("URL paths on other hosts and prose stay as they were", () => {
    for (const name of ["zw", "q"]) {
      as(name);
      const t = `visit https://example.com/${name}/docs and /srv/${name}/data; ${name} said hi, the ${name}-team, ${name.toUpperCase()}`;
      expect(hidePrivatePaths(t)).toBe(t);
    }
    as("zw");
    expect(hidePrivatePaths(`https://example.com${homeFor("zw")}/docs`)).toBe(
      `https://example.com${homeFor("zw")}/docs`,
    );
  });
  it("hides localhost file URIs and escaped local separators without rewriting the suffix", () => {
    as("qx");
    expect(hidePrivatePaths(`file://LOCALHOST${homeFor("qx")}/a%20b.txt?x=%2F`)).toBe(
      `file://LOCALHOST${H}/a%20b.txt?x=%2F`,
    );
    expect(hidePrivatePaths("file://localhost/%2FUsers%2f%71x%2Ffolder")).toBe(
      `file://localhost/${H}%2Ffolder`,
    );
    expect(hidePrivatePaths("%2fUsers%2Fqx%2ffolder")).toBe(`${H}%2ffolder`);
    expect(hidePrivatePaths("C%3A%5cUsers%5Cqx%5Cfolder")).toBe(`${H}%5Cfolder`);
  });
  it("keeps remote URLs byte for byte even when their paths or query values look local", () => {
    as("quincy");
    const urls = [
      `file://nas${homeFor("quincy")}/%2fUsers%2fquincy`,
      `https://example.com/?path=${homeFor("quincy")}&login=quincy`,
      "https://example.com/o'neil?login=quincy",
      "'https://example.com/o'(archive)=quincy'",
      "file://localhost.example/%2FUsers%2Fquincy",
      "//example.com/?path=%2fUsers%2fquincy",
    ];
    for (const url of urls) expect(hidePrivatePaths(url)).toBe(url);
  });
  it("keeps a paired remote URL and redacts a separately delimited home path next to it", () => {
    as("quincy");
    const url = "https://example.com/o'neil/archive(v2)?login=quincy";
    const markdown = `See [the notes](${url}),(${homeFor("quincy")}/report.md) for the local copy.`;
    expect(hidePrivatePaths(markdown)).toBe(
      `See [the notes](${url}),(${H}/report.md) for the local copy.`,
    );
    const quoted = `Entries: '${url}','${homeFor("quincy")}/report.md'.`;
    expect(hidePrivatePaths(quoted)).toBe(`Entries: '${url}','${H}/report.md'.`);
  });
  it("ends a Markdown link before adjacent unwrapped local prose", () => {
    as("quincy");
    const remote = "https://example.com/archive(v2)/notes?login=quincy";
    expect(
      hidePrivatePaths(`See [the notes](${remote}),${homeFor("quincy")}/report.md next.`),
    ).toBe(`See [the notes](${remote}),${H}/report.md next.`);
    expect(
      hidePrivatePaths(`See [the [notes]](${remote})${homeFor("quincy")}/report.md next.`),
    ).toBe(`See [the [notes]](${remote})${H}/report.md next.`);
    expect(
      hidePrivatePaths(
        `Keep https://example.com/archive(v2),${homeFor("quincy")}/report.md intact.`,
      ),
    ).toBe(`Keep https://example.com/archive(v2),${homeFor("quincy")}/report.md intact.`);
  });
  it("a longer folder name that starts with the home name is not cut", () => {
    as("qx");
    const neighbors = `${homeFor("qxi")}/a ${homeFor("qx2")}`;
    expect(hidePrivatePaths(neighbors)).toBe(neighbors);
  });
});
