// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as policy from "../src/adapters/policy.js";
import { AskBoundaryRefused, askForkRules } from "../src/tasks/ask-claude.js";
import * as team from "../src/team/claude-run.js";
import { HermesRunHeld, hermesProfile } from "../src/tasks/hermes-task.js";
import { PLAIN_ERROR } from "../src/tasks/sandbox-task.js";
import { endLine } from "../src/team/text.js";
import { FAILURE_SENTENCES, failed } from "../src/status/lifecycle.js";
import { ASK_TRUTH_LINES } from "@baoboo/protocol";

let base: string;
beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-sandboxsize4-")));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const NO_LINKS = {
  fs: { readdir: () => [], lstat: () => ({ ino: 1, dev: 1, nlink: 1 }) },
} as never;

const homeOf = (name: string): { home: string; dataDir: string; root: string } => {
  const home = path.join(base, name, "home");
  const dataDir = path.join(home, ".baoboo");
  fs.mkdirSync(dataDir, { recursive: true });
  const root = path.join(home, "Baoboo", "Workspaces");
  for (const n of ["old-conversation-a", "someone-else"])
    fs.mkdirSync(path.join(root, n), { recursive: true });
  fs.writeFileSync(path.join(root, ".owners.json"), "{}");
  return { home, dataDir, root };
};

const teamRun = (o: { home: string; dataDir: string; project: string; owned?: string[] }) =>
  team.teamBoundary({
    home: o.home,
    project: o.project,
    dataDir: o.dataDir,
    agentDir: path.join(o.dataDir, "agents", "d1"),
    extraReads: [],
    owned: o.owned ?? [],
    list: () => {
      throw new Error("Team lists no level");
    },
    links: NO_LINKS,
  });

const askRun = (o: { home: string; dataDir: string; project: string; owned?: string[] }) =>
  askForkRules({
    home: o.home,
    project: o.project,
    dataDir: o.dataDir,
    agentDir: path.join(o.dataDir, "agents", "d1"),
    owned: o.owned ?? [],
    links: NO_LINKS,
  });

const refusal = (f: () => unknown): AskBoundaryRefused | undefined => {
  try {
    f();
  } catch (e) {
    if (e instanceof AskBoundaryRefused) return e;
    throw e;
  }
  return undefined;
};

const headless = (run: string, o: { home: string; owned?: string[]; wholes?: string[] }) =>
  policy.wholeRootBoundary({
    home: o.home,
    runFolders: [run],
    list: () => [],
    owned: o.owned ?? [],
    wholes: o.wholes ?? [],
  });

describe("a shared project that is the Workspaces root", () => {
  it("Team: the project IS the Workspaces root: not started", () => {
    const { home, dataDir, root } = homeOf("ws-team");
    const r = refusal(() => teamRun({ home, dataDir, project: root }));
    expect(r?.code).toBe("protected_folder");
    expect(r?.detail).toContain(root);
  });

  it("Team: the project HOLDS the Workspaces root: not started", () => {
    const { home, dataDir } = homeOf("ws-team-holds");
    const r = refusal(() => teamRun({ home, dataDir, project: path.join(home, "Baoboo") }));
    expect(r?.code).toBe("protected_folder");
  });

  it("Team: the root reached through another spelling (a link to it) is caught by folder identity", () => {
    const { home, dataDir, root } = homeOf("ws-team-link");
    const link = path.join(base, "ws-team-link", "shared-project");
    fs.symlinkSync(root, link);
    const r = refusal(() =>
      team.teamBoundary({
        home,
        project: link,
        dataDir,
        agentDir: path.join(dataDir, "agents", "d1"),
        extraReads: [],
        owned: [],
        list: () => [],
        real: (p) => p,
        links: NO_LINKS,
      }),
    );
    expect(r?.code).toBe("protected_folder");
  });

  it("headless builder: a run folder that is the Workspaces root is refused with the plain reason", () => {
    const { home, root } = homeOf("ws-headless");
    const b = headless(root, { home, wholes: [root] });
    expect(b.refuse).toBeDefined();
    expect(b.refuse!.startsWith(policy.CLOSED_PLACE_IN_PROJECT)).toBe(true);
  });

  it("Ask: the project IS the Workspaces root: held", () => {
    const { home, dataDir, root } = homeOf("ws-ask");
    expect(refusal(() => askRun({ home, dataDir, project: root }))?.code).toBe("protected_folder");
  });

  it("Ask: the hold gives the same plain text as the headless builder, not a raw '<a> holds <b>'", () => {
    const { home, dataDir } = homeOf("ws-ask-text");
    const r = refusal(() => askRun({ home, dataDir, project: path.join(home, "Baoboo") }));
    expect(r?.code).toBe("protected_folder");
    expect(r?.detail).toBe(policy.CLOSED_PLACE_IN_PROJECT);
  });
});

describe("a shared project that is an owned Homebrew prefix", () => {
  it("Ask: project = /opt/homebrew (owned): held before anything is built", () => {
    const { home, dataDir } = homeOf("brew-ask");
    const r = refusal(() =>
      askRun({ home, dataDir, project: "/opt/homebrew", owned: ["/opt/homebrew"] }),
    );
    expect(r?.code).toBe("protected_folder");
  });

  it("Team: project = /opt/homebrew (owned): not started", () => {
    const { home, dataDir } = homeOf("brew-team");
    const r = refusal(() =>
      teamRun({ home, dataDir, project: "/opt/homebrew", owned: ["/opt/homebrew"] }),
    );
    expect(r?.code).toBe("protected_folder");
  });

  it("headless builder: run folder = /opt/homebrew (owned): refused", () => {
    const { home } = homeOf("brew-headless");
    const b = headless("/opt/homebrew", { home, owned: ["/opt/homebrew"] });
    expect(b.refuse).toBe(policy.CLOSED_ROOT_HOLD);
  });

  it("a project INSIDE an owned prefix: someone else's run is held; the owner's own is unchanged", () => {
    const { home } = homeOf("brew-inside");
    const b = headless("/opt/homebrew/proj", { home, owned: ["/opt/homebrew"] });
    expect(b.refuse).toBe(policy.CLOSED_ROOT_HOLD);
    const own = policy.wholeRootBoundary({
      home,
      runFolders: ["/opt/homebrew/proj"],
      list: () => [],
      owned: ["/opt/homebrew"],
      wholes: [],
      holdFixed: false,
    });
    expect(own.refuse).toBeUndefined();
    expect(own.closed).toContain("/opt/homebrew");
  });
});

describe("a shared project that holds independent owned entries", () => {
  const crowd = (name: string) => {
    const { home, dataDir } = homeOf(name);
    const project = path.join(base, name, "shared");
    const owned = Array.from({ length: 50 }, (_, k) => path.join(project, `owned-${k}`));
    for (const o of owned) fs.mkdirSync(o, { recursive: true });
    return { home, dataDir, project, owned };
  };

  it("Ask: held (red: one relative deny per entry, a crowd refused as Baoboo's local paths)", () => {
    const c = crowd("o4-ask");
    expect(refusal(() => askRun(c))?.code).toBe("protected_folder");
  });

  it("Team: not started", () => {
    const c = crowd("o4-team");
    expect(refusal(() => teamRun(c))?.code).toBe("protected_folder");
  });

  it("headless builder: refused", () => {
    const c = crowd("o4-headless");
    expect(headless(c.project, c).refuse?.startsWith(policy.CLOSED_PLACE_IN_PROJECT)).toBe(true);
  });

  it("an owned entry written through a link into the project is caught by folder identity", () => {
    const c = crowd("o4-link");
    const link = path.join(base, "o4-link", "alias");
    fs.symlinkSync(c.project, link);
    const hit = policy.runFolderHoldsClosedPlace([c.project], [path.join(link, "owned-3")]);
    expect(hit?.[0]).toBe(c.project);
  });

  it("owned entries NEXT TO the project (not in it) are unchanged: the run builds", () => {
    const { home, dataDir } = homeOf("o4-next");
    const parent = path.join(base, "o4-next", "apps");
    const owned = [path.join(parent, "a"), path.join(parent, "b")];
    for (const o of owned) fs.mkdirSync(o, { recursive: true });
    const project = path.join(base, "o4-next", "project");
    fs.mkdirSync(project);
    expect(refusal(() => askRun({ home, dataDir, project, owned }))).toBeUndefined();
    expect(refusal(() => teamRun({ home, dataDir, project, owned }))).toBeUndefined();
    expect(headless(project, { home, owned }).refuse).toBeUndefined();
  });
});

describe("the check itself", () => {
  it("a level that cannot be checked counts as held (fail closed)", () => {
    const dir = path.join(base, "locked");
    const inner = path.join(dir, "inner");
    fs.mkdirSync(inner, { recursive: true });
    fs.chmodSync(dir, 0o000);
    try {
      if (process.getuid?.() === 0) return;
      expect(policy.runFolderHoldsClosedPlace(["/somewhere/else"], [inner])).toBeDefined();
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });

  it("Ask: a closed place that could not be checked (EACCES) is held as 'couldn't check'; one the project holds keeps its text", () => {
    if (process.getuid?.() === 0)
      throw new Error("this test needs a normal user: as root a locked folder is still readable");
    const { home, dataDir, root } = homeOf("ask-unchecked");
    const project = path.join(home, "projects", "app");
    fs.mkdirSync(project, { recursive: true });
    const locked = path.dirname(root);
    fs.chmodSync(locked, 0o000);
    try {
      expect(policy.runFolderHoldsClosedPlace([project], [root])?.[2]).toBe("unchecked");
      const r = refusal(() => askRun({ home, dataDir, project }));
      expect(r?.code).toBe("closed_place_unchecked");
      expect(r?.detail).toBe(policy.CLOSED_PLACE_UNCHECKED);
    } finally {
      fs.chmodSync(locked, 0o755);
    }
    expect(refusal(() => askRun({ home, dataDir, project }))).toBeUndefined();
    expect(policy.runFolderHoldsClosedPlace([locked], [root])?.[2]).toBeUndefined();
    const held = refusal(() => askRun({ home, dataDir, project: locked }));
    expect(held?.code).toBe("protected_folder");
    expect(held?.detail).toBe(policy.CLOSED_PLACE_IN_PROJECT);
  });

  it("missing places are checked by their path only", () => {
    expect(
      policy.runFolderHoldsClosedPlace(["/no/such/run"], ["/no/such/run/inside", "/elsewhere/x"]),
    ).toEqual(["/no/such/run", "/no/such/run/inside"]);
    expect(policy.runFolderHoldsClosedPlace(["/no/such/run"], ["/no/such/other"])).toBeUndefined();
  });
});

describe("a place reached through a linked parent", () => {
  it("a place under a link that points INTO the project (a subfolder) holds", () => {
    const project = path.join(base, "f3", "project");
    const sub = path.join(project, "sub");
    fs.mkdirSync(path.join(sub, "closed"), { recursive: true });
    const link = path.join(base, "f3", "link");
    fs.symlinkSync(sub, link);
    expect(policy.runFolderHoldsClosedPlace([project], [path.join(link, "closed")])).toEqual([
      project,
      path.join(link, "closed"),
    ]);
  });

  it("a place not made yet under such a link holds too (its nearest existing folder is resolved)", () => {
    const project = path.join(base, "f3b", "project");
    const sub = path.join(project, "sub");
    fs.mkdirSync(sub, { recursive: true });
    const link = path.join(base, "f3b", "link");
    fs.symlinkSync(sub, link);
    expect(
      policy.runFolderHoldsClosedPlace([project], [path.join(link, "not-yet", "deeper")])?.[0],
    ).toBe(project);
  });

  it("a link to a folder NEXT TO the project does not hold", () => {
    const project = path.join(base, "f3c", "project");
    const side = path.join(base, "f3c", "side");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(side, "closed"), { recursive: true });
    const link = path.join(base, "f3c", "link");
    fs.symlinkSync(side, link);
    expect(
      policy.runFolderHoldsClosedPlace([project], [path.join(link, "closed")]),
    ).toBeUndefined();
  });
});

describe("a Hermes run whose folder IS an owned root", () => {
  const hermesBase = {
    level: "ask" as const,
    home: "/Users/u",
    runTemp: "/private/tmp/bb-1/ab",
    install: {
      entry: "/H/hermes-agent/venv/bin/hermes",
      roots: ["/H/hermes-agent", "/Users/u/.local/share/uv/py"],
    },
    ownerHomeDenied: ["/H/auth.json"],
    secrets: [],
    relayPort: 4321,
    listDir: () => [],
  };

  it("folder /opt/homebrew with /opt/homebrew owned: refused, never a profile without its deny", () => {
    expect(() =>
      hermesProfile({
        ...hermesBase,
        folder: "/opt/homebrew",
        ownedRoots: ["/opt/homebrew", "/usr/local"],
      }),
    ).toThrow(policy.CLOSED_PLACE_IN_PROJECT);
  });

  it("a folder that HOLDS an owned root: refused", () => {
    const folder = path.join(base, "f2", "project");
    const owned = path.join(folder, "owned");
    fs.mkdirSync(owned, { recursive: true });
    expect(() => hermesProfile({ ...hermesBase, folder, ownedRoots: [owned] })).toThrow(
      policy.CLOSED_PLACE_IN_PROJECT,
    );
  });

  it("an owned root next to the folder stays a deny root, as before", () => {
    const folder = path.join(base, "f2n", "project");
    const owned = path.join(base, "f2n", "owned");
    for (const d of [folder, owned]) fs.mkdirSync(d, { recursive: true });
    expect(hermesProfile({ ...hermesBase, folder, ownedRoots: [owned] }).extras.denyRoots).toEqual([
      owned,
    ]);
  });
});

describe("what the owner and the chat are told", () => {
  it("a headless hold for a closed place is the protected_folder status, not the generic not_started", () => {
    const { home, root } = homeOf("f1-headless");
    const b = headless(root, { home, wholes: [root] });
    expect(b.refuse).toBeDefined();
    expect(policy.boundaryRefusalReason(b.refuse!)).toBe("protected_folder");
    expect(policy.boundaryRefusalReason(policy.FIXED_CLOSURE_HOLD)).toBe("protected_folder");
    expect(policy.boundaryRefusalReason("the AIs' work folder cannot be listed")).toBe(
      "not_started",
    );
    expect(failed("protected_folder").detail).toBe(FAILURE_SENTENCES.protected_folder);
  });

  it("every protected_folder sentence also names the closed places this package refuses, and a narrower folder", () => {
    const t = ASK_TRUTH_LINES["not_delivered.protected_folder"];
    if (!t) throw new Error("ASK_TRUTH_LINES has no not_delivered.protected_folder row");
    for (const s of [t.owner, FAILURE_SENTENCES.protected_folder!]) {
      expect(s).toMatch(/keeps private/);
    }
    expect(t.owner).toMatch(/Workspaces folder/);
    expect(t.owner).toMatch(/app folder/);
    expect(t.fix).toMatch(/holds only the project's own files/);
    expect(FAILURE_SENTENCES.protected_folder).toMatch(/only its own files/);
    expect(FAILURE_SENTENCES.protected_folder!.length).toBeLessThanOrEqual(120);
  });
});

describe("the owner's own runs are unchanged", () => {
  it("Team: a task from the owner's own session (for_owner) into the Workspaces root is not held by the new check", () => {
    const { home, dataDir, root } = homeOf("own-team");
    const own = refusal(() =>
      team.teamBoundary({
        home,
        project: root,
        dataDir,
        agentDir: path.join(dataDir, "agents", "d1"),
        extraReads: [],
        owned: [],
        list: () => {
          throw new Error("Team lists no level");
        },
        links: NO_LINKS,
        forOwner: true,
      }),
    );
    expect(own?.detail ?? "").not.toContain(policy.CLOSED_PLACE_IN_PROJECT);
    expect(refusal(() => teamRun({ home, dataDir, project: root }))?.detail).toContain(
      policy.CLOSED_PLACE_IN_PROJECT,
    );
  });

  it("Ask: the owner's own copy (ownersOwn, 's option) is not held by the new check", () => {
    const { home, dataDir, root } = homeOf("own-ask");
    const own = refusal(() =>
      askForkRules({
        home,
        project: root,
        dataDir,
        agentDir: path.join(dataDir, "agents", "d1"),
        owned: [],
        links: NO_LINKS,
        ownersOwn: true,
      }),
    );
    expect(own?.code).toBe("protected_folder");
    expect(own?.detail).toBe(policy.CLOSED_PLACE_IN_PROJECT);
    expect(refusal(() => askRun({ home, dataDir, project: root }))?.code).toBe("protected_folder");
  });

  it("Ask: the owner's own copy is not held for an other-people closure (an owned place) inside the project", () => {
    const { home, dataDir } = homeOf("own-ask-owned");
    const project = path.join(home, "projects", "app");
    const place = path.join(project, "tools");
    fs.mkdirSync(place, { recursive: true });
    const run = (ownersOwn: boolean) =>
      refusal(() =>
        askForkRules({
          home,
          project,
          dataDir,
          agentDir: path.join(dataDir, "agents", "d1"),
          owned: [place],
          links: NO_LINKS,
          ownersOwn,
        }),
      );
    expect(run(false)?.code).toBe("protected_folder");
    expect(run(true)).toBeUndefined();
  });
});

const hermesBaseOf = () => ({
  level: "ask" as const,
  home: "/Users/u",
  runTemp: "/private/tmp/bb-1/ab",
  install: {
    entry: "/H/hermes-agent/venv/bin/hermes",
    roots: ["/H/hermes-agent", "/Users/u/.local/share/uv/py"],
  },
  ownerHomeDenied: ["/H/auth.json"],
  secrets: [],
  relayPort: 4321,
  listDir: () => [],
});

describe("a closed-place check that could not finish, as the person reads it", () => {
  const lockedSetup = (name: string) => {
    if (process.getuid?.() === 0)
      throw new Error("this test needs a normal user: as root a locked folder is still readable");
    const h = homeOf(name);
    const project = path.join(h.home, "projects", "app");
    fs.mkdirSync(project, { recursive: true });
    return { ...h, project, locked: path.dirname(h.root) };
  };
  const withLocked = (dir: string, f: () => void): void => {
    fs.chmodSync(dir, 0o000);
    try {
      f();
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  };
  const OWNER_STEP =
    /Make sure your account can open your home folder, Baoboo's folders and your apps' install folders/;
  const LISTABLE = FAILURE_SENTENCES.folder_not_listable!;

  it("Ask: the chat line, the asker's and the owner's lines say the check couldn't finish and what the owner does", () => {
    const { home, dataDir, project, locked } = lockedSetup("musta-ask");
    withLocked(locked, () => {
      const r = refusal(() => askRun({ home, dataDir, project }));
      expect(r?.code).toBe("closed_place_unchecked");
      const chat = failed(r!.code).detail!;
      expect(chat).toBe(
        "A folder Baoboo checks wouldn't open, so it didn't answer. Its owner can make sure their account opens it, then resend.",
      );
      expect(chat).not.toBe(LISTABLE);
      const row = ASK_TRUTH_LINES[`not_delivered.${r!.code}`]!;
      expect(row.owner).toMatch(
        /^Baoboo couldn't open a folder it has to check first, so it can't tell whether this project holds a folder it keeps private/,
      );
      expect(row.fix).toMatch(OWNER_STEP);
      expect(row.fix).toMatch(/then ask again\.$/);
      expect(row.fix).not.toMatch(/different project/);
      expect(row.asker).toMatch(/^Not delivered: /);
      expect(row.asker).toMatch(/send it again once its owner has fixed this/);
    });
  });

  it("headless builder: the reason names the folder that couldn't be read, and the status sentence says so", () => {
    const { home, project, root, locked } = lockedSetup("musta-headless");
    withLocked(locked, () => {
      const b = headless(project, { home, wholes: [root] });
      expect(b.refuse).toBe(
        `${policy.CLOSED_PLACE_UNCHECKED} (couldn't read ${root}, on the way to ${root})`,
      );
      expect(b.refuse).not.toMatch(/ holds \//);
      const why = policy.boundaryRefusalReason(b.refuse!);
      expect(why).toBe("closed_place_unchecked");
      expect(failed(why).detail).toBe(FAILURE_SENTENCES.closed_place_unchecked);
      expect(failed(why).detail).toMatch(/Its owner can make sure their account opens/);
    });
    expect(headless(project, { home, wholes: [root] }).refuse).toBeUndefined();
  });

  it("team: the line the team reads is '<worker> couldn't finish: ...' with the owner's next step", () => {
    const { home, dataDir, project, locked } = lockedSetup("musta-team");
    withLocked(locked, () => {
      const r = refusal(() => teamRun({ home, dataDir, project }));
      expect(r?.code).toBe("closed_place_unchecked");
      expect(r?.detail.startsWith(policy.CLOSED_PLACE_UNCHECKED)).toBe(true);
      expect(endLine("Ada", "failed", team.teamRefusalWhy(r!.code))).toBe(
        "Ada couldn't finish: Baoboo couldn't open a folder it has to check first, so it can't tell whether the project holds one it keeps closed to the AIs' work, and it played it safe. Its owner can make sure their account can open Baoboo's folders and the apps' install folders on that computer, then try again",
      );
    });
  });

  it("Hermes: the run is held with its own reason (never 'its app is not set up correctly'), Ask and Sandbox", () => {
    const { project, root, locked } = lockedSetup("musta-hermes");
    withLocked(locked, () => {
      let held: unknown;
      try {
        hermesProfile({ ...hermesBaseOf(), folder: project, ownedRoots: [root] });
      } catch (e) {
        held = e;
      }
      expect(held).toBeInstanceOf(HermesRunHeld);
      expect((held as HermesRunHeld).reason).toBe("closed_place_unchecked");
      expect(failed((held as HermesRunHeld).reason).detail).toBe(
        FAILURE_SENTENCES.closed_place_unchecked,
      );
      expect(PLAIN_ERROR.closed_place_unchecked).toMatch(
        /The owner can make sure their account can open/,
      );
    });
    const inside = path.join(project, "owned");
    fs.mkdirSync(inside, { recursive: true });
    let real: unknown;
    try {
      hermesProfile({ ...hermesBaseOf(), folder: project, ownedRoots: [inside] });
    } catch (e) {
      real = e;
    }
    expect((real as HermesRunHeld).reason).toBe("protected_folder");
    expect((real as HermesRunHeld).detail.startsWith(policy.CLOSED_PLACE_IN_PROJECT)).toBe(true);
    expect(PLAIN_ERROR.protected_folder).toMatch(/share a narrower project folder/);
  });

  it("a real hold wins over a level that couldn't be checked, wherever it comes in the list", () => {
    const { home, project, root, locked } = lockedSetup("musta-real-wins");
    const inside = path.join(project, "tools");
    fs.mkdirSync(inside);
    withLocked(locked, () => {
      expect(policy.runFolderHoldsClosedPlace([project], [root, inside])).toEqual([
        project,
        inside,
      ]);
      const b = headless(project, { home, wholes: [root], owned: [inside] });
      expect(b.refuse?.startsWith(policy.CLOSED_PLACE_IN_PROJECT)).toBe(true);
      expect(policy.boundaryRefusalReason(b.refuse!)).toBe("protected_folder");
    });
  });
});
