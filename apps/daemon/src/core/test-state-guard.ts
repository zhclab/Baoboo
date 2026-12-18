// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const TEST_MARKERS = [
  "VITEST",
  "JEST_WORKER_ID",
  "BAOBOO_TEST",
  "BAOBOO_TEST_RUN_ROOT",
  "BAOBOO_TEST_ROOTS",
  "BAOBOO_TEST_REAL_HOME",
  "BAOBOO_TEST_STATE_DIR",
] as const;

export function testMarker(env: NodeJS.ProcessEnv): string | undefined {
  for (const k of TEST_MARKERS) if ((env[k] ?? "") !== "") return k;
  if (env.NODE_ENV === "test") return "NODE_ENV=test";
  return undefined;
}

export class TestStateFolderError extends Error {
  constructor(readonly marker: string) {
    super(
      `Baoboo thinks it's inside a test (${marker} is set in this terminal), so it won't touch your real data. ` +
        `Not testing? Unset ${marker.split("=")[0]} (or open a fresh terminal) and run it again. If it comes back in a new terminal, check your shell startup files.`,
    );
    this.name = "TestStateFolderError";
  }
}

export function assertTestStateFolder(env: NodeJS.ProcessEnv, explicit: string | undefined): void {
  if (explicit) return;
  const m = testMarker(env);
  if (m) throw new TestStateFolderError(m);
}
