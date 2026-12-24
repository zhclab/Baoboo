// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import {
  teamSetCanonical,
  canonicalGrantJson,
  canonicalTeamDocument,
  createSupervisorOrigins,
  parseSignedTeamDocument,
  teamSigningBytes,
  type TeamDocument,
} from "@baoboo/protocol";
import { generateDeviceKey } from "../src/core/keys.js";
import {
  APPROVE_HELPER_NAME,
  approveProposal,
  createApprovalKey,
  scriptedApprovalChannel,
  type SpawnApproveHelper,
} from "../src/session-bind/grants-approve.js";
import { localDate } from "../src/session-bind/grants-content.js";
import { approverKeyId } from "../src/session-bind/grants-crypto.js";
import { proposeAddAtAsk } from "../src/session-bind/grants-propose.js";
import { fileAnchorPlace, GrantStore } from "../src/session-bind/grants-store.js";
import {
  approveTeam,
  helperTeamChannel,
  parseTeamApprovalResponse,
  proposeTeam,
  scriptedTeamChannel,
  TeamProposalError,
  type TeamApprovalChannel,
  type TeamApprovalRequest,
  type TeamMemberInput,
} from "../src/session-bind/grants-team-approve.js";
import {
  describeTeamTexts,
  NOTE_TEAM,
  teamSetDigest,
  parseTeamDocText,
  type TeamCard,
} from "../src/session-bind/grants-team-content.js";
import { teamAnchorPlace } from "../src/session-bind/grants-team-store.js";
import { helperLineAccepted } from "../src/session-bind/helper-protocol.js";
import { expectEvery } from "./every.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HELPER = callableHelper(
  path.resolve(here, "../native/approve-helper/prebuilt", APPROVE_HELPER_NAME),
);
const canRunHelper = !onlyOn(["darwin"], "the committed macOS approval helper's team window");

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const f of cleanups.splice(0)) f();
});

const origins = createSupervisorOrigins({ newTaskId: () => crypto.randomUUID() });

interface Ai {
  input: TeamMemberInput;
  store: () => GrantStore;
}
async function team(n: number, names = ["Lead", "Worker", "Checker", "Fourth"]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "team-window-")));
  const owner = uuidv7();
  const computer = uuidv7();
  const ais: Ai[] = [];
  const dbs: Database.Database[] = [];
  for (let i = 0; i < n; i++) {
    const keyDir = path.join(root, `ai${i}`);
    const dir = path.join(keyDir, "grants");
    const project = path.join(root, `project${i}`);
    fs.mkdirSync(project, { recursive: true });
    const device = generateDeviceKey().key;
    const db = new Database(":memory:");
    dbs.push(db);
    const ai = { ai_id: uuidv7(), device_id: uuidv7() };
    const store = () =>
      new GrantStore({
        dir,
        identity: { ...ai, device_public_key: device.publicKeyB64 },
        anchors: [
          fileAnchorPlace(path.join(dir, "policy.anchor"), "folder"),
          fileAnchorPlace(path.join(root, "state", `policy-${i}`), "outer"),
        ],
        teamAnchors: [
          teamAnchorPlace(path.join(dir, "team.anchor"), "folder"),
          teamAnchorPlace(path.join(root, "state", `team-${i}`), "outer"),
        ],
        computerId: () => computer,
        db,
        deviceKey: device,
        keyDir,
      });
    const s = store();
    const p = proposeAddAtAsk(
      s.read(),
      {
        ...ai,
        owner_id: owner,
        source: { host: "claude-code", native_session_id: `sess-${i}`, project_dir: project },
        project_dir: project,
      },
      [{ actor_id: uuidv7(), baoboo_id: "23456789", name: "Bob" }],
    )!;
    const r = await approveProposal({
      store: s,
      proposal: p,
      channel: scriptedApprovalChannel({ answer: () => true }),
      deviceKey: device,
      keyDir,
      hints: {},
    });
    expect(r.result).toBe("allowed");
    ais.push({
      input: {
        store: s,
        keyDir,
        deviceKey: device,
        ai: { ...ai, baoboo_id: `${70000000 + i * 1111}`, name: names[i]! },
      },
      store,
    });
  }
  cleanups.push(() => {
    for (const d of dbs) d.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, owner, computer, ais };
}

describe("the store side of the team window", () => {
  it("one window for three AIs signs and stores every team.json, and the stored team serves a local hand-over only", async () => {
    const t = await team(3);
    const shown: TeamCard[] = [];
    const channel = scriptedTeamChannel({ answer: () => true, shown });
    const proposal = proposeTeam(t.ais.map((a) => a.input));
    expect(proposal.map((p) => p.mode)).toEqual(["fresh", "fresh", "fresh"]);
    const r = await approveTeam({ proposal, channel });
    expect(r).toEqual({ result: "allowed", epochs: [1, 1, 1] });
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      kind: "team_first",
      title: "My team",
      question: "Let these AIs hand work to each other on this computer?",
      allow: "Allow team",
      note: NOTE_TEAM,
    });
    expect(shown[0]!.rows[0]!.startsWith("Team: Lead (7000 0000), ")).toBe(true);
    expect(new Set(shown[0]!.rows[0]!.slice(6).split(", "))).toEqual(
      new Set(["Lead (7000 0000)", "Worker (7000 1111)", "Checker (7000 2222)"]),
    );
    expect(shown[0]!.rows).toContain(
      "Worker (7000 1111) → Lead (7000 0000): up to 3 steps in a chain, up to 100 hand-overs a day, until you remove it, read only",
    );
    expect(shown[0]!.rows).toHaveLength(1 + 6);
    for (const a of t.ais) {
      const s = a.store();
      const v = s.readTeam();
      expect(v.state).toBe("ok");
      expect(v.document!.team.map((g) => g.grantee).sort()).toEqual(
        t.ais
          .filter((b) => b !== a)
          .map((b) => b.input.ai.ai_id)
          .sort(),
      );
      const file = JSON.parse(
        fs.readFileSync(path.join(a.input.keyDir, "grants", "team.json"), "utf8"),
      );
      const p = parseSignedTeamDocument(file);
      expect(p.ok).toBe(true);
      const pub = fs.readFileSync(path.join(a.input.keyDir, "approval.pub"), "utf8").trim();
      expect(p.ok && p.signature.key_id).toBe(approverKeyId(pub));
      expect(s.read().state).toBe("ok");
    }
    const lead = t.ais[0]!.input.ai;
    const worker = t.ais[1]!.store();
    const teamId = worker.readTeam().document!.team[0]!.team_id;
    const committed = t.ais.map((a) => a.store().readTeam().document!);
    const digest = crypto
      .createHash("sha256")
      .update(
        teamSetCanonical(
          committed.map((d) => ({ ai_id: d.ai_id, device_id: d.device_id, team: d.team })),
        ),
      )
      .digest("hex");
    for (const d of committed) {
      expect(d.team_set.digest).toBe(digest);
      expect(d.team_set.members.map((m) => m.ai_id).sort()).toEqual(
        t.ais.map((a) => a.input.ai.ai_id).sort(),
      );
      expectEvery(d.team, (g) => g.permission_mode === "plan", "team rows");
    }
    expectEvery(
      shown[0]!.rows.slice(1),
      (r) => r.endsWith(", read only"),
      "card rows after the header",
    );
    const req = (origin: ReturnType<typeof origins.recordLocalOwner>["origin"]) => ({
      team_set: { digest, complete: true },
      origin,
      team_id: teamId,
      sender: { ai_id: lead.ai_id, owner_id: t.owner, device_id: lead.device_id },
      hop: 1,
      chain: [lead.ai_id],
      handovers_today: { team_id: teamId, count: 0 },
      host_run: "fork" as const,
    });
    expect(worker.decideTeam(req(origins.recordLocalOwner().origin)).ok).toBe(true);
    expect(worker.decideTeam(req(origins.recordRemote().origin)).ok).toBe(false);
  });

  it("Not now stores nothing; a signed text other than the one asked about stores nothing, for any member", async () => {
    const t = await team(2);
    const no = await approveTeam({
      proposal: proposeTeam(t.ais.map((a) => a.input)),
      channel: scriptedTeamChannel({ answer: () => false }),
    });
    expect(no).toEqual({ result: "declined" });
    for (const a of t.ais) expect(a.store().readTeam().state).toBe("missing");
    const honest = scriptedTeamChannel({ answer: () => true });
    const lying: TeamApprovalChannel = {
      kind: "test",
      async requestTeam(req, ctl) {
        const r = await honest.requestTeam(req, ctl);
        if (r.decision !== "allow") return r;
        const m = req.members[1]!;
        const d = JSON.parse(m.next_doc) as TeamDocument;
        d.team[0]!.extra_reads = ["/Users"];
        const doc = canonicalTeamDocument(d);
        const k = crypto.createPrivateKey({
          key: Buffer.from(
            (
              JSON.parse(fs.readFileSync(path.join(m.key_dir, "approval.key"), "utf8")) as {
                pkcs8: string;
              }
            ).pkcs8,
            "base64url",
          ),
          format: "der",
          type: "pkcs8",
        });
        const sig = crypto.sign(null, Buffer.from(teamSigningBytes(doc)), k).toString("base64url");
        return {
          ...r,
          docs: [r.docs[0]!, { doc, sig: { ...r.docs[1]!.sig, sig } }],
        };
      },
    };
    const bad = await approveTeam({
      proposal: proposeTeam(t.ais.map((a) => a.input)),
      channel: lying,
    });
    expect(bad).toEqual({ result: "failed", reason: "signed_another_document", committed: 0 });
    for (const a of t.ais) expect(a.store().readTeam().state).toBe("missing");
  });

  it("a member's own key must sign its document: another member's key is refused before anything is stored", async () => {
    const t = await team(2);
    const honest = scriptedTeamChannel({ answer: () => true });
    const swapped: TeamApprovalChannel = {
      kind: "test",
      async requestTeam(req, ctl) {
        const r = await honest.requestTeam(req, ctl);
        return r.decision === "allow"
          ? { ...r, docs: [r.docs[0]!, { ...r.docs[1]!, sig: r.docs[0]!.sig }] }
          : r;
      },
    };
    const r = await approveTeam({
      proposal: proposeTeam(t.ais.map((a) => a.input)),
      channel: swapped,
    });
    expect(r).toMatchObject({ result: "failed", committed: 0 });
    for (const a of t.ais) expect(a.store().readTeam().state).toBe("missing");
  });

  it("adding a third AI later: the first two get their next document, the new one its first, all in one window", async () => {
    const t = await team(3);
    const [a, b, c] = t.ais as [Ai, Ai, Ai];
    expect(
      (
        await approveTeam({
          proposal: proposeTeam([a.input, b.input]),
          channel: scriptedTeamChannel({ answer: () => true }),
        })
      ).result,
    ).toBe("allowed");
    const teamId = a.store().readTeam().document!.team[0]!.team_id;
    expect(() => proposeTeam([a.input, b.input])).toThrow(TeamProposalError);
    const shown: TeamCard[] = [];
    const p = proposeTeam([a.input, b.input, c.input]);
    expect(p.map((x) => x.mode)).toEqual(["successor", "successor", "fresh"]);
    const r = await approveTeam({
      proposal: p,
      channel: scriptedTeamChannel({ answer: () => true, shown }),
    });
    expect(r).toEqual({ result: "allowed", epochs: [2, 2, 1] });
    expect(shown[0]).toMatchObject({ kind: "team_widen", allow: "Allow change" });
    expect(shown[0]!.rows.at(-1)).toBe("2 other lines stay as before");
    for (const x of [a, b, c]) {
      const d = x.store().readTeam().document!;
      expect(d.team).toHaveLength(2);
      expect(new Set(d.team.map((g) => g.team_id))).toEqual(new Set([teamId]));
    }
  });

  it("a removed member is added back with a NEW row: the removed row never returns", async () => {
    const t = await team(2);
    const [a, b] = t.ais as [Ai, Ai];
    await approveTeam({
      proposal: proposeTeam([a.input, b.input]),
      channel: scriptedTeamChannel({ answer: () => true }),
    });
    const s = a.store();
    const old = s.readTeam().document!.team[0]!.grant_id;
    expect(s.narrowTeam(a.input.deviceKey, { kind: "revoke", grant_id: old }).ok).toBe(true);
    const p = proposeTeam([a.input, b.input]);
    expect(p.map((x) => x.mode)).toEqual(["successor", "successor"]);
    const r = await approveTeam({
      proposal: p,
      channel: scriptedTeamChannel({ answer: () => true }),
    });
    expect(r.result).toBe("allowed");
    const now = a.store().readTeam().effective!.rows;
    expect(now).toHaveLength(1);
    expect(now[0]!.grant_id).not.toBe(old);
  });

  it("a window over part of a team is refused; a wider mode only on request, and on the card", async () => {
    const t = await team(3);
    const [a, b, c] = t.ais as [Ai, Ai, Ai];
    await approveTeam({
      proposal: proposeTeam([a.input, b.input, c.input]),
      channel: scriptedTeamChannel({ answer: () => true }),
    });
    expect(() => proposeTeam([a.input, b.input])).toThrow(/List every AI of the team/);
    const t2 = await team(2);
    const shown: TeamCard[] = [];
    const p = proposeTeam(
      t2.ais.map((x) => x.input),
      { permissionMode: "acceptEdits" },
    );
    expect(
      (
        await approveTeam({
          proposal: p,
          channel: scriptedTeamChannel({ answer: () => true, shown }),
        })
      ).result,
    ).toBe("allowed");
    expectEvery(
      shown[0]!.rows.slice(1),
      (r) => r.endsWith("may edit files in its own folder, no commands"),
      "card rows after the header",
    );
    for (const x of t2.ais)
      expectEvery(
        x.store().readTeam().document!.team,
        (g) => g.permission_mode === "acceptEdits",
        "team rows",
      );
  });

  it("the same folder under another spelling is one folder (a link to it, or a/../a)", async () => {
    const t = await team(2);
    const [a, b] = t.ais as [Ai, Ai];
    const link = path.join(t.root, "link-to-ai0");
    fs.symlinkSync(a.input.keyDir, link);
    const dotted = `${a.input.keyDir}/../${path.basename(a.input.keyDir)}`;
    for (const other of [link, dotted]) {
      expect(other).not.toBe(a.input.keyDir);
      expect(() => proposeTeam([a.input, { ...b.input, keyDir: other }])).toThrow(/same folder/);
      const proposal = proposeTeam([a.input, b.input]);
      const bad = [
        proposal[0]!,
        { ...proposal[1]!, input: { ...proposal[1]!.input, keyDir: other } },
      ];
      expect(
        await approveTeam({ proposal: bad, channel: scriptedTeamChannel({ answer: () => true }) }),
      ).toEqual({
        result: "failed",
        reason: "same_folder",
        committed: 0,
      });
    }
  });

  it("refuses to offer a window for AIs of different owners, a single AI, or an AI without a confirmed friend list", async () => {
    const t1 = await team(1);
    const t2 = await team(1);
    expect(() => proposeTeam([t1.ais[0]!.input])).toThrow(/at least two/);
    expect(() => proposeTeam([t1.ais[0]!.input, t2.ais[0]!.input])).toThrow(/belong to you/);
  });
});

describe("the helper's answer is read strictly", () => {
  const ok = {
    nonce: "n1",
    decision: "allow",
    docs: [{ doc: "{}", sig: { key_id: "k", alg: "ed25519", sig: "s" } }],
    dwell_ms: 5,
  };
  it.each([
    ["an allow for one member", JSON.stringify(ok), 1, "allow"],
    ["another nonce", JSON.stringify({ ...ok, nonce: "n2" }), 1, "deny"],
    ["fewer documents than members", JSON.stringify(ok), 2, "deny"],
    ["an extra field", JSON.stringify({ ...ok, more: 1 }), 1, "deny"],
    ["two lines", JSON.stringify(ok) + "\n" + JSON.stringify(ok), 1, "deny"],
    [
      "a duplicate key",
      JSON.stringify(ok).replace('"nonce":"n1"', '"nonce":"n1","nonce":"n1"'),
      1,
      "deny",
    ],
    ["a deny", JSON.stringify({ nonce: "n1", decision: "deny" }), 1, "deny"],
  ])("%s", (_n, out, members, want) => {
    expect(parseTeamApprovalResponse(out, "n1", members).decision).toBe(want);
  });
});

const run = (line: string, timezone?: string): Record<string, unknown> => {
  const r = spawnSync(HELPER, [], {
    input: line + "\n",
    encoding: "utf8",
    timeout: 15_000,
    env: timezone ? { ...process.env, TZ: timezone } : undefined,
  });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim()) as Record<string, unknown>;
};
const checkLine = (line: string, decision?: string) =>
  run(JSON.stringify({ v: 2, op: "check", line, ...(decision ? { decision } : {}) }));

function checkingTeamChannel(
  decision: string,
  seen: Array<Record<string, unknown>>,
): TeamApprovalChannel {
  const spawnHelper: SpawnApproveHelper = () => {
    let written = "";
    let onData: (b: Buffer) => void = () => {};
    let onClose: () => void = () => {};
    return {
      stdin: {
        write: (s: string) => void (written += s),
        on: () => undefined,
        end: () => {
          const a = checkLine(written.slice(0, -1), decision);
          seen.push(a);
          setImmediate(() => {
            onData(Buffer.from(JSON.stringify(a.answer) + "\n"));
            onClose();
          });
        },
      },
      stdout: { on: (_e, f) => void (onData = f) },
      on: (e, f) => {
        if (e === "close") onClose = f as () => void;
      },
      kill: () => {},
    };
  };
  return helperTeamChannel({ platform: "darwin", helper: HELPER, spawnHelper })!;
}


import { teamCommand, TEAM_NO_AIS } from "../src/commands/team.js";
import { ACCESS_NEEDS_SCREEN } from "../src/commands/access.js";
import { AI_SESSION_REFUSAL } from "../src/core/agent-host.js";
import { grantStoreFor } from "../src/session-bind/grants-store.js";
import type { AgentContext } from "../src/core/agent-context.js";
import { callableHelper } from "./callable-helper.js";
import { onlyOn } from "./platform-skip.js";

const APPROVAL_QUEUE = "baoboo-approval-window.q";
afterAll(() => fs.rmSync(path.join(os.tmpdir(), APPROVAL_QUEUE), { recursive: true, force: true }));

async function pairedAis(n: number): Promise<AgentContext[]> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "team-cli-")));
  const owner = uuidv7();
  const out: AgentContext[] = [];
  for (let i = 0; i < n; i++) {
    const db = new Database(":memory:");
    const ctx = {
      agent: { actor_id: uuidv7(), device_id: uuidv7(), handle: `${80000000 + i * 1111}` },
      dir: path.join(root, `ai${i}`),
      deviceKey: generateDeviceKey().key,
      store: { db },
      close: () => db.close(),
    } as unknown as AgentContext;
    fs.mkdirSync(ctx.dir, { recursive: true });
    const project = path.join(root, `p${i}`);
    fs.mkdirSync(project);
    const s = grantStoreFor(ctx);
    const p = proposeAddAtAsk(
      s.read(),
      {
        ai_id: ctx.agent.actor_id,
        device_id: ctx.agent.device_id,
        owner_id: owner,
        source: { host: "claude-code", native_session_id: `s${i}`, project_dir: project },
        project_dir: project,
      },
      [{ actor_id: uuidv7(), baoboo_id: "23456789", name: "Bob" }],
    )!;
    const r = await approveProposal({
      store: s,
      proposal: p,
      channel: scriptedApprovalChannel({ answer: () => true }),
      deviceKey: ctx.deviceKey,
      keyDir: ctx.dir,
      hints: {},
    });
    expect(r.result).toBe("allowed");
    out.push(ctx);
  }
  cleanups.push(() => {
    for (const c of out) c.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return out;
}

describe("baoboo team", () => {
  const names = (cs: AgentContext[]) =>
    Object.fromEntries(cs.map((c, i) => [c.agent.actor_id, ["Lead", "Worker", "Checker"][i]!]));

  it("allow: one window, then the team is shown; remove takes an AI out at once with no window", async () => {
    const cs = await pairedAis(3);
    const out: string[] = [];
    const shown: TeamCard[] = [];
    const base = { home: "/nonexistent", out: (l: string) => void out.push(l) };
    const seams = {
      contexts: cs,
      names: names(cs),
      insideAi: false,
      platform: "darwin" as const,
      teamForRelease: true,
    };
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        seams: { ...seams, channel: scriptedTeamChannel({ answer: () => true, shown }) },
      }),
    ).toBe(0);
    expect(shown).toHaveLength(1);
    expect(out.pop()).toBe(
      "Saved: Lead (8000 0000), Worker (8000 1111), Checker (8000 2222) are a team on this computer.",
    );
    expect(await teamCommand({ ...base, seams })).toBe(0);
    expect(out.splice(0)).toHaveLength(6);
    expect(await teamCommand({ ...base, sub: "remove", ids: ["80001111"], seams })).toBe(0);
    expect(out.pop()).toBe(
      "Done. Worker (8000 1111) no longer takes or hands team work on this computer.",
    );
    await teamCommand({ ...base, seams });
    expect(out.splice(0).sort()).toEqual([
      "Checker (8000 2222) can hand work to Lead (8000 0000)",
      "Lead (8000 0000) can hand work to Checker (8000 2222)",
    ]);
    const again: TeamCard[] = [];
    const allowTwo = () =>
      teamCommand({
        ...base,
        sub: "allow",
        ids: ["80000000", "80002222"],
        seams: { ...seams, channel: scriptedTeamChannel({ answer: () => true, shown: again }) },
      });
    expect(await allowTwo()).toBe(0);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ kind: "team_narrow", allow: "Save" });
    expect(again[0]!.rows.filter((r) => r.endsWith("no longer allowed"))).toHaveLength(2);
    expect(await allowTwo()).toBe(0);
    expect(again).toHaveLength(1);
    expect(out.pop()).toBe("These AIs are already a team on this computer.");
  });

  it("allow is refused inside an AI session, without a window, on Linux, and with fewer than two AIs; Not now saves nothing", async () => {
    const cs = await pairedAis(2);
    const out: string[] = [];
    const base = { home: "/nonexistent", out: (l: string) => void out.push(l) };
    const shown: TeamCard[] = [];
    const ch = scriptedTeamChannel({ answer: () => true, shown });
    const seams = {
      contexts: cs,
      names: names(cs),
      platform: "darwin" as const,
      teamForRelease: true,
    };
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        seams: { ...seams, insideAi: true, channel: ch },
      }),
    ).toBe(1);
    expect(out.pop()).toBe(AI_SESSION_REFUSAL);
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        seams: { ...seams, insideAi: false, channel: null },
      }),
    ).toBe(1);
    expect(out.pop()).toBe(ACCESS_NEEDS_SCREEN);
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        seams: { contexts: cs, insideAi: false, platform: "linux", teamForRelease: true },
      }),
    ).toBe(3);
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        ids: ["80000000"],
        seams: { ...seams, insideAi: false, channel: ch },
      }),
    ).toBe(1);
    expect(out.pop()).toBe(TEAM_NO_AIS);
    expect(shown).toHaveLength(0);
    expect(
      await teamCommand({
        ...base,
        sub: "allow",
        seams: { ...seams, insideAi: false, channel: scriptedTeamChannel({ answer: () => false }) },
      }),
    ).toBe(1);
    expect(out.pop()).toBe("Nothing was changed.");
    for (const c of cs) expect(grantStoreFor(c).readTeam().state).toBe("missing");
  });
});
