// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { hostVersionOf } from "../src/core/host-version.js";
import { parseAgyVersion } from "../src/tasks/agy-task.js";
import { headlessProbe } from "../src/core/readiness.js";

describe("host versions are whole tokens", () => {
  it("plain releases as the hosts print them", () => {
    expect(hostVersionOf("2.1.325 (Claude Code)\n")).toBe("2.1.325");
    expect(hostVersionOf("codex-cli 0.167.1")).toBe("0.167.1");
    expect(hostVersionOf("agy 1.5.10\n")).toBe("1.5.10");
    expect(hostVersionOf("v1.2.3")).toBe("1.2.3");
  });
  it("a pre-release, a build, a four-part or a longer number is not the measured release", () => {
    expect(hostVersionOf("2.1.325-beta.1 (Claude Code)")).toBe("2.1.325-beta.1");
    expect(hostVersionOf("2.1.325+dev")).toBe("2.1.325+dev");
    expect(hostVersionOf("2.1.325.1")).toBeUndefined();
    expect(hostVersionOf("12.1.3250")).toBe("12.1.3250");
    expect(hostVersionOf("x2.1.325")).toBeUndefined();
    expect(hostVersionOf("")).toBeUndefined();
    expect(parseAgyVersion("agy 1.5.10-rc1")).toBe("1.5.10-rc1");
  });
});

describe("sweep: readiness", () => {
  it("a Claude Code pre-release of a measured release is an unchecked version, never ok", async () => {
    const probe = (out: string) =>
      headlessProbe({
        kind: "claude",
        bin: () => "/bin/claude",
        version: async () => out,
        measured: ["2.1.325"],
        signedIn: () => "yes",
      })();
    expect(await probe("2.1.325 (Claude Code)")).toBe("ok");
    expect(await probe("2.1.325-beta.1 (Claude Code)")).toBe("unchecked_version");
    expect(await probe("2.1.325.7 (Claude Code)")).toBe("unknown");
  });
});

describe("readiness for a version no list names", () => {
  const probe = (localRoute?: (v: string) => boolean | Promise<boolean>) =>
    headlessProbe({
      kind: "claude",
      bin: () => "/bin/claude",
      version: async () => "2.1.999 (Claude Code)",
      measured: ["2.1.325"],
      signedIn: () => "yes",
      ...(localRoute ? { localRoute } : {}),
    });
  it("is held, not refused, while this computer's own check can still admit the version", async () => {
    expect(await probe(() => true)()).toBe("ok");
  });
  it("is unchecked once that check cannot admit it (failed, revoked) or when nothing says so", async () => {
    expect(await probe(() => false)()).toBe("unchecked_version");
    expect(await probe()()).toBe("unchecked_version");
    expect(
      await probe(() => {
        throw new Error("x");
      })(),
    ).toBe("unchecked_version");
  });
  it("asks again every time: a self-test that fails after the version was cached turns it back", async () => {
    let admits = true;
    const p = probe(() => admits);
    expect(await p()).toBe("ok");
    admits = false;
    expect(await p()).toBe("unchecked_version");
  });
  it("never lifts a signed-out host, and never changes a listed version", async () => {
    const out = headlessProbe({
      kind: "claude",
      bin: () => "/bin/claude",
      version: async () => "2.1.999",
      measured: [],
      signedIn: () => "no",
      localRoute: () => true,
    });
    expect(await out()).toBe("signed_out");
  });
});
