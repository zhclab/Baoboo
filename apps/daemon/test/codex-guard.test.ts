// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { describe, expect, it } from "vitest";
import { codexHomeDir } from "../src/core/host-config.js";
import { findHolder } from "../src/session-bind/codex-holder.js";
import { CodexServerClient } from "../src/session-bind/codex-server.js";
import {
  assertNotRealCodexHomeInTests,
  RealCodexHomeError,
} from "../src/session-bind/codex-test-guard.js";

const TID = "00000000-0000-7000-8000-000000000001";

describe("guard: the real Codex home is never used by a test", () => {
  const realHome = process.env.BAOBOO_TEST_REAL_HOME;
  it("the harness gives the real home, and HOME is a decoy, so the default Codex home is not the real one", () => {
    expect(realHome).toBeTruthy();
    expect(process.env.HOME).not.toBe(realHome);
    if (!process.env.CODEX_HOME) expect(codexHomeDir()).not.toBe(path.join(realHome!, ".codex"));
  });
  it("findHolder and the server client refuse the real ~/.codex (and anything inside it)", () => {
    const real = path.join(realHome!, ".codex");
    expect(() => findHolder(real, TID)).toThrow(RealCodexHomeError);
    expect(() => findHolder(path.join(real, "sub"), TID)).toThrow(RealCodexHomeError);
    expect(() => new CodexServerClient({ codexHome: real })).toThrow(RealCodexHomeError);
    expect(() => new CodexServerClient({ codexHome: `${realHome}/./.codex/` })).toThrow(
      RealCodexHomeError,
    );
  });
  it("only under test: without the harness's variables nothing is refused", () => {
    expect(() => assertNotRealCodexHomeInTests("/Users/x/.codex", {})).not.toThrow();
    expect(() =>
      assertNotRealCodexHomeInTests("/Users/x/.codex", { BAOBOO_TEST_REAL_HOME: "/Users/x" }),
    ).toThrow(RealCodexHomeError);
    expect(() =>
      assertNotRealCodexHomeInTests("/Users/x/.codex-scratch", {
        BAOBOO_TEST_REAL_HOME: "/Users/x",
      }),
    ).not.toThrow();
  });
});
