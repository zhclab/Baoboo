// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";

vi.mock("../src/team/release-switch.js", async (orig) => ({
  ...(await orig<typeof import("../src/team/release-switch.js")>()),
  TEAM_FOR_RELEASE: true,
  gateTeamTools: <T>(t: T[]) => t,
}));

afterEach(() => vi.restoreAllMocks());

describe("--help names baoboo team", () => {
  it("with its three forms, in plain words", async () => {
    const w = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await main(["--help"]);
    const text = w.mock.calls.map((c) => String(c[0])).join("");
    expect(text).toContain("baoboo team [allow [<Baoboo ID> ...] | remove <Baoboo ID>]");
    const block = text.slice(text.indexOf("baoboo team"), text.indexOf("baoboo team") + 400);
    expect(block).toMatch(/one Baoboo window/);
    expect(block).toMatch(/remove is at once/);
    expect(block).not.toMatch(/\b(bind|roster|daemon|wake)\b/i);
  });
});
