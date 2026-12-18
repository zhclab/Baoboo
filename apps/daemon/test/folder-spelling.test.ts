// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { onlyOn } from "./platform-skip.js";
import {
  ASK_FORKS_FOLDER,
  prepareForkIn,
  stashForkIn,
  transcriptStateIn,
} from "../src/tasks/host-facts.js";
import {
  projectDirsOf,
  projectFolderName,
  transcriptPath,
} from "../src/session-bind/transcript.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const SRC = "11111111-1111-4111-8111-111111111111";
const FORK = "22222222-2222-4222-8222-222222222222";

function owner(folder: string): { claude: string; root: string; started: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-"));
  dirs.push(root);
  const claude = path.join(root, ".claude");
  const started = path.join(root, folder);
  fs.mkdirSync(started, { recursive: true });
  const p = path.join(claude, "projects", projectFolderName(fs.realpathSync.native(started)));
  fs.mkdirSync(p, { recursive: true });
  const lines = [
    {
      type: "user",
      uuid: "u1",
      sessionId: SRC,
      cwd: fs.realpathSync.native(started),
      message: { content: "OWNER" },
    },
    {
      type: "assistant",
      uuid: "a1",
      sessionId: SRC,
      parentUuid: "u1",
      message: { content: "done" },
    },
  ];
  fs.writeFileSync(
    path.join(p, `${SRC}.jsonl`),
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
  return { claude, root, started };
}
const made = (claude: string): string =>
  path.join(claude, "projects", ASK_FORKS_FOLDER, `${FORK}.jsonl`);

describe("the Ask copy is made whatever spelling of the working folder the binding holds", () => {
  it("the owner moved on to another folder (a `cd`): the copy is made from the folder the session was started in", () => {
    const { claude, root } = owner("proj B1");
    const later = path.join(root, "proj B2");
    fs.mkdirSync(later);
    expect(prepareForkIn(claude, SRC, FORK, later, "a1")).toBe(true);
    const got = fs.readFileSync(made(claude), "utf8");
    expect(got).toContain(FORK);
    expect(got).not.toContain(SRC);
  });

  it.skipIf(onlyOn(["darwin"], "a case variant needs a case-insensitive volume (macOS's default)"))(
    "a case variant of the folder (case-insensitive volume): found, kept out and moved out under the host's own name",
    () => {
      const { claude, root, started } = owner("Case Proj");
      const variant = path.join(root, "case proj");
      expect(fs.realpathSync(variant)).not.toBe(fs.realpathSync.native(variant));
      expect(projectDirsOf(path.join(claude, "projects"), variant)).toContain(
        path.join(claude, "projects", projectFolderName(fs.realpathSync.native(started))),
      );
      expect(prepareForkIn(claude, SRC, FORK, variant, "a1")).toBe(true);
      expect(transcriptStateIn(claude, variant, FORK)).toBe("present");
      fs.rmSync(made(claude));
      const runFolder = path.join(
        claude,
        "projects",
        projectFolderName(fs.realpathSync.native(variant)),
      );
      fs.writeFileSync(path.join(runFolder, `${FORK}.jsonl`), "{}\n");
      expect(stashForkIn(claude, FORK, variant)).toBe(true);
      expect(fs.existsSync(path.join(runFolder, `${FORK}.jsonl`))).toBe(false);
      expect(fs.existsSync(made(claude))).toBe(true);
    },
  );

  it("a link to the folder, and /var for /private/var: found under the real path", () => {
    const { claude, root, started } = owner("real proj");
    const link = path.join(root, "link to proj");
    fs.symlinkSync(started, link);
    expect(prepareForkIn(claude, SRC, FORK, link, "a1")).toBe(true);
    if (process.platform === "darwin" && started.startsWith("/private/var/")) {
      fs.rmSync(made(claude));
      expect(prepareForkIn(claude, SRC, FORK, started.slice("/private".length), "a1")).toBe(true);
    }
  });

  it("a folder with spaces on another volume's spelling: the plain name rule, nothing else", () => {
    expect(projectFolderName("/Volumes/Work Disk/My Proj")).toBe("-Volumes-Work-Disk-My-Proj");
    const { claude, started } = owner("ext proj with spaces");
    expect(prepareForkIn(claude, SRC, FORK, started, "a1")).toBe(true);
  });

  it("still refused: no such session anywhere, a source that is a link, a source only in the Ask forks folder", () => {
    const { claude, root, started } = owner("proj");
    const other = path.join(root, "elsewhere");
    fs.mkdirSync(other);
    expect(prepareForkIn(claude, "33333333-3333-4333-8333-333333333333", FORK, other)).toBe(false);
    const linked = "44444444-4444-4444-8444-444444444444";
    const p = path.dirname(transcriptPath(claude, started, SRC)!);
    const q = path.join(claude, "projects", "-elsewhere");
    fs.mkdirSync(q);
    fs.symlinkSync(path.join(p, `${SRC}.jsonl`), path.join(q, `${linked}.jsonl`));
    expect(prepareForkIn(claude, linked, FORK, other)).toBe(false);
    const kept = "55555555-5555-4555-8555-555555555555";
    fs.mkdirSync(path.join(claude, "projects", ASK_FORKS_FOLDER), { recursive: true });
    fs.copyFileSync(
      path.join(p, `${SRC}.jsonl`),
      path.join(claude, "projects", ASK_FORKS_FOLDER, `${kept}.jsonl`),
    );
    expect(prepareForkIn(claude, kept, FORK, other)).toBe(false);
    expect(fs.existsSync(made(claude))).toBe(false);
  });
});
