// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import {
  LockUnsupportedError,
  acquireLock,
  acquireLockAsync,
  holderLabel,
  readLock,
} from "../lock.js";
import { compareVersions, versionInfo } from "../../version.js";
import {
  FIRST_RECORDED_VERSION,
  SCHEMA_PLAN,
  crashPoint,
  dataVersionPath,
  forwardPath,
  newDataVersion,
  readDataVersion,
  unfinishedRestore,
  writeDataVersion,
  type DataVersion,
  type SchemaPlan,
  type StepRecord,
  type StepState,
} from "./data-version.js";
import { GATE_SENTENCES, GateRefusal, hasData, newerSentence, restoringRefusal } from "./gate.js";
import { backupBeforeMigration, expireSchemaBackups, type SchemaDeps } from "./data-schema.js";
import {
  addReview,
  emptyJournal,
  journalPath,
  readJournal,
  writeJournal,
  type Journal,
  type JournalStatus,
} from "./journal.js";

export type StepOutcome = "done" | "quarantined" | "unavailable";

export interface StepContext {
  home: string;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  data(): unknown;
  saveData(value: unknown): void;
  crash(name: string): void;
  heldAis: readonly string[];
  review(kind: string, text: string): void;
}

export interface MigrationStep {
  id: string;
  thing: string;
  needs?: readonly string[];
  mayWait?: boolean;
  verify(ctx: StepContext): Promise<boolean> | boolean;
  run(ctx: StepContext): Promise<StepOutcome | void> | StepOutcome | void;
}


const REGISTRY: MigrationStep[] = [];

export function registerStep(step: MigrationStep): void {
  if (REGISTRY.some((s) => s.id === step.id))
    throw new Error(`migration step ${step.id} is registered twice`);
  REGISTRY.push(step);
}

function backupCause(sentence: string): string {
  const at = sentence.indexOf("\nDetails: ");
  if (at >= 0) return sentence.slice(at + 10);
  const mb = /about (\d+) MB/.exec(sentence);
  return mb ? `not enough free disk space, about ${mb[1]} MB needed` : sentence;
}

export const registeredSteps = (): readonly MigrationStep[] => REGISTRY;

export const SHOW_AFTER_FAILURES = 3;
const RETRY_DELAYS_MS = [1000, 10_000];

export const RUNNER_LOCK = "runner.lock";
export const runnerLockPath = (home: string): string => path.join(home, RUNNER_LOCK);

export const MIGRATE_SENTENCES = {
  busy: (holder: string): string =>
    `Baoboo is running on this computer (${holder}) and finishes the update itself. To finish it now instead, stop it and run the update again:\n  baoboo run --stop\n  baoboo migrate`,
  updating: "Updating Baoboo's data on this computer (one time).",
  couldNotFinish: (thing: string, error: string): string =>
    `Baoboo couldn't finish this part of the update on this computer: ${thing}. To try again, run:\n  baoboo migrate\nDetails: ${error}`,
  aiHeld: (holder: string): string =>
    `Another Baoboo process keeps one of your AIs online (${holder}). Stop it: press Ctrl-C where it runs, or run:\n  baoboo run --stop\nThen run this again:\n  baoboo migrate`,
  undoneAgain:
    "another program changed it back after every start. Close that program (for example Claude Code), then run `baoboo migrate` in a terminal.",
  waits: (thing: string): string =>
    `${thing}: waits until this computer is online and you have accepted the new Terms in the Baoboo app.`,
  olderVersion: (things: string[]): string =>
    `These were changed again on this computer since Baoboo last checked, and Baoboo updated them again: ${things.join(", ")}.`,
} as const;

export interface StepResult {
  id: string;
  thing: string;
  outcome: "verified" | "done" | "quarantined" | "unavailable" | "failed" | "blocked";
  ran: boolean;
  failures: number;
  shown: boolean;
  error?: string;
}

export type MigrationResult =
  | {
      kind: "ran";
      state: DataVersion["state"];
      generation: number;
      steps: StepResult[];
      reran: string[];
    }
  | { kind: "busy"; holder: string; ai?: true };

export const WAIT_RETRY_MS = 10 * 60_000;

export interface RunMigrationOptions {
  home: string;
  steps?: readonly MigrationStep[];
  lockHeld?: boolean;
  version?: string;
  env?: NodeJS.ProcessEnv;
  out?: (line: string) => void;
  retryDelaysMs?: readonly number[];
  now?: () => Date;
  only?: readonly string[];
  schemaDeps?: SchemaDeps;
  schemaPlan?: SchemaPlan;
  hopSteps?: Readonly<Record<string, readonly MigrationStep[]>>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

let runQueue: Promise<unknown> = Promise.resolve();

export function runMigration(o: RunMigrationOptions): Promise<MigrationResult> {
  const next = runQueue.then(
    () => runMigrationNow(o),
    () => runMigrationNow(o),
  );
  runQueue = next.catch(() => undefined);
  return next;
}

async function runMigrationNow(o: RunMigrationOptions): Promise<MigrationResult> {
  assertRecordsReadable(o.home, o.version ?? versionInfo().version, o.schemaPlan);
  let release: (() => void) | undefined;
  if (!o.lockHeld) {
    release = acquireLock(runnerLockPath(o.home), "migrate");
    if (!release) {
      const h = readLock(runnerLockPath(o.home));
      return { kind: "busy", holder: holderLabel(h?.role, h?.pid) };
    }
  }
  let engines: EngineLocks | undefined;
  try {
    engines = await holdEngineLocks(o.home);
    if (!o.lockHeld && engines.held.length) {
      return { kind: "busy", holder: engines.held[0]!.holder, ai: true };
    }
    return await runLocked(
      o,
      engines.held.map((h) => h.device),
    );
  } finally {
    engines?.release();
    release?.();
  }
}

interface EngineLocks {
  held: Array<{ device: string; holder: string }>;
  release(): void;
}

async function holdEngineLocks(home: string): Promise<EngineLocks> {
  const releases: Array<() => void> = [];
  const held: EngineLocks["held"] = [];
  let devices: string[] = [];
  try {
    devices = fs
      .readdirSync(path.join(home, "agents"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
  }
  for (const device of devices) {
    const file = path.join(home, "agents", device, "engine.lock");
    let rel: (() => void) | undefined;
    try {
      rel = await acquireLockAsync(file, "migrate");
    } catch (e) {
      if (!(e instanceof LockUnsupportedError)) throw e;
      held.push({ device, holder: "unknown" });
      continue;
    }
    if (rel) releases.push(rel);
    else {
      const h = readLock(file);
      held.push({ device, holder: holderLabel(h?.role, h?.pid) });
    }
  }
  return { held, release: () => releases.splice(0).forEach((r) => r()) };
}

function assertRecordsReadable(home: string, version: string, plan?: SchemaPlan): void {
  const dv = readDataVersion(home, version, plan);
  if (dv.kind === "newer") throw new GateRefusal("newer", newerSentence(dv));
  const unfinished = unfinishedRestore(home);
  if (unfinished !== undefined) throw restoringRefusal(unfinished, plan);
  const jr = readJournal(home);
  if (jr.kind === "newer") throw new GateRefusal("newer", GATE_SENTENCES.newer);
  if (dv.kind === "damaged" || jr.kind === "damaged")
    throw new GateRefusal("damaged", GATE_SENTENCES.damaged);
}

async function runLocked(
  o: RunMigrationOptions,
  heldAis: readonly string[],
): Promise<MigrationResult> {
  const steps = o.steps ?? registeredSteps();
  const env = o.env ?? process.env;
  const out = o.out ?? (() => undefined);
  const now = o.now ?? (() => new Date());
  const version = o.version ?? versionInfo().version;
  const delays = o.retryDelaysMs ?? RETRY_DELAYS_MS;

  const plan = o.schemaPlan ?? SCHEMA_PLAN;
  assertRecordsReadable(o.home, version, plan);
  const dv = readDataVersion(o.home, version, plan);
  const jr = readJournal(o.home);
  if (dv.kind !== "ok" && dv.kind !== "absent") throw new Error("unreachable");
  if (jr.kind !== "ok" && jr.kind !== "absent") throw new Error("unreachable");

  const record: DataVersion =
    dv.kind === "ok"
      ? dv.record
      : newDataVersion({
          from: fromOf(o.home),
          myVersion: version,
          format: Math.min(plan.current, FIRST_RECORDED_VERSION),
        });
  const journal: Journal = jr.kind === "ok" ? jr.record : emptyJournal();
  const wasComplete = record.state === "complete";
  record.written_by = version;
  journal.starts += 1;

  const saveRecord = (): void => writeDataVersion(o.home, record, env);
  const saveJournal = (): void => writeJournal(o.home, journal, env);
  if (!wasComplete) out(MIGRATE_SENTENCES.updating);
  saveRecord();
  saveJournal();

  const backupDeps: SchemaDeps = o.schemaDeps ?? {};
  const runHops = async (): Promise<string | undefined> => {
    for (const hop of forwardPath(record.format, plan.current, plan.forward)) {
      const key = `${hop.from}-${hop.to}`;
      if (!record.schema_backups?.[hop.from]) {
        try {
          const id = await backupBeforeMigration({
            home: o.home,
            env,
            deps: backupDeps,
            version: hop.from,
          });
          record.schema_backups = { ...record.schema_backups, [hop.from]: id };
        } catch (e) {
          if (!(e instanceof GateRefusal) || e.reason !== "no_backup") throw e;
          out(e.message);
          return e.message;
        }
      }
      record.state = "migrating";
      saveRecord();
      for (const step of o.hopSteps?.[key] ?? []) {
        const id = `hop-${key}:${step.id}`.slice(0, 64);
        if (record.steps[id]?.state === "done") continue;
        const ctx = contextFor(step, o.home, env, out, journal, saveJournal, heldAis);
        try {
          if (!(await verifies(step, ctx))) {
            await step.run(ctx);
            if (!(await verifies(step, ctx)))
              throw new Error("it ran, but Baoboo could not check that it worked");
          }
          record.steps[id] = { state: "done", failures: 0 };
          saveRecord();
        } catch (e) {
          record.steps[id] = {
            state: "failed",
            failures: (record.steps[id]?.failures ?? 0) + 1,
          };
          saveRecord();
          out(MIGRATE_SENTENCES.couldNotFinish(step.thing, msg(e)));
          return msg(e);
        }
      }
      record.format = hop.to;
      saveRecord();
    }
    return undefined;
  };
  const hopStopped = (why: string): MigrationResult => ({
    kind: "ran",
    state: "migrating",
    generation: record.generation,
    reran: [],
    steps: steps.map((s) => ({
      id: s.id,
      thing: s.thing,
      outcome: "blocked",
      ran: false,
      failures: record.steps[s.id]?.failures ?? 0,
      shown: false,
      error: why,
    })),
  });
  if (dv.kind === "ok" && record.format < plan.current) {
    const why = await runHops();
    if (why) return hopStopped(why);
  }

  if (
    record.state !== "complete" &&
    hasData(o.home) &&
    !Object.values(record.steps).some((s) => s.state !== "failed")
  ) {
    try {
      const id = await backupBeforeMigration({ home: o.home, env, deps: backupDeps });
      record.schema_backups = { ...record.schema_backups, "1": id };
      saveRecord();
    } catch (e) {
      if (!(e instanceof GateRefusal) || e.reason !== "no_backup") throw e;
      const thing = steps.find((s) => s.id === "backup")?.thing ?? "the backup of Baoboo's data";
      const failures = (record.steps.backup?.failures ?? 0) + 1;
      const cause = backupCause(e.message);
      record.steps.backup = { state: "failed", failures };
      journal.steps.backup = {
        status: "failed",
        at: now().toISOString(),
        attempts: 1,
        thing,
        error: cause.slice(0, 2000),
      };
      if (failures === SHOW_AFTER_FAILURES)
        addReview(
          journal,
          {
            kind: "step_failed",
            step: "backup",
            text: MIGRATE_SENTENCES.couldNotFinish(thing, cause),
          },
          now(),
        );
      saveRecord();
      saveJournal();
      out(e.message);
      const shown = failures >= SHOW_AFTER_FAILURES;
      return {
        kind: "ran",
        state: record.state,
        generation: record.generation,
        reran: [],
        steps: steps.map((s) =>
          s.id === "backup"
            ? {
                id: s.id,
                thing: s.thing,
                outcome: "failed",
                ran: true,
                failures,
                shown,
                error: cause,
              }
            : {
                id: s.id,
                thing: s.thing,
                outcome: "blocked",
                ran: false,
                failures: record.steps[s.id]?.failures ?? 0,
                shown: false,
                error: "waits for the backup",
              },
        ),
      };
    }
  }

  const results: StepResult[] = [];
  const endedWell = new Set<string>();
  const reran: string[] = [];

  const isWell = (st: StepState | undefined): boolean => st === "done" || st === "quarantined";
  for (const step of steps) {
    const prev: StepRecord | undefined = record.steps[step.id];
    if (o.only && !o.only.includes(step.id)) {
      if (isWell(prev?.state)) endedWell.add(step.id);
      continue;
    }
    const ctx = contextFor(step, o.home, env, out, journal, saveJournal, heldAis);
    const missing = (step.needs ?? []).filter((n) => !endedWell.has(n));
    if (missing.length) {
      const waitsText = `waits for another part of the update to finish first (${missing.map((n) => steps.find((s) => s.id === n)?.thing ?? n).join(", ")})`;
      setJournal(journal, step, "blocked", now(), 0, waitsText);
      saveJournal();
      results.push({
        id: step.id,
        thing: step.thing,
        outcome: "blocked",
        ran: false,
        failures: prev?.failures ?? 0,
        shown: (prev?.failures ?? 0) >= SHOW_AFTER_FAILURES,
        error: waitsText,
      });
      continue;
    }

    if (await verifies(step, ctx)) {
      const state: StepState = prev?.state === "quarantined" ? "quarantined" : "done";
      if (prev?.state !== state || prev.failures !== 0) {
        record.steps[step.id] = { ...prev, state, failures: 0 };
        saveRecord();
      }
      const j = journal.steps[step.id];
      if (!j || (j.status !== "done" && j.status !== "quarantined")) {
        setJournal(journal, step, state, now(), 0);
        saveJournal();
      }
      endedWell.add(step.id);
      results.push({
        id: step.id,
        thing: step.thing,
        outcome: "verified",
        ran: false,
        failures: 0,
        shown: false,
      });
      continue;
    }

    const wasDone = isWell(prev?.state);
    const streak = wasDone ? (prev?.failures ?? 0) : 0;
    if (wasDone && streak === 0) reran.push(step.id);
    setJournal(journal, step, "started", now(), 0);
    saveJournal();
    crashPoint(`step:${step.id}:started`, env);

    let outcome: StepOutcome | undefined;
    let error = "";
    let attempts = 0;
    for (let i = 0; i <= delays.length; i++) {
      if (i > 0) await sleep(delays[i - 1]!);
      attempts++;
      try {
        const r = (await step.run(ctx)) ?? "done";
        crashPoint(`step:${step.id}:ran`, env);
        if (r === "unavailable" && step.mayWait) {
          outcome = r;
          break;
        }
        if (r === "unavailable") throw new Error("this part could not run right now");
        if (await verifies(step, ctx)) {
          outcome = r;
          break;
        }
        error = "it ran, but Baoboo could not check that it worked";
      } catch (e) {
        error = msg(e);
      }
      out(`${step.thing}: ${error}${i < delays.length ? " (trying again)" : ""}`);
    }

    if (outcome) {
      const undone = outcome !== "unavailable" && wasDone ? streak + 1 : 0;
      record.steps[step.id] = { ...prev, state: outcome, failures: undone };
      saveRecord();
      setJournal(
        journal,
        step,
        outcome,
        now(),
        attempts,
        undone ? MIGRATE_SENTENCES.undoneAgain : undefined,
      );
      if (undone === SHOW_AFTER_FAILURES)
        addReview(
          journal,
          {
            kind: "step_failed",
            step: step.id,
            text: MIGRATE_SENTENCES.couldNotFinish(step.thing, MIGRATE_SENTENCES.undoneAgain),
          },
          now(),
        );
      saveJournal();
      crashPoint(`step:${step.id}:recorded`, env);
      if (outcome !== "unavailable") endedWell.add(step.id);
      results.push({
        id: step.id,
        thing: step.thing,
        outcome,
        ran: true,
        failures: undone,
        shown: undone >= SHOW_AFTER_FAILURES,
        ...(undone ? { error: MIGRATE_SENTENCES.undoneAgain } : {}),
      });
      continue;
    }

    const failures = (prev?.failures ?? 0) + 1;
    record.steps[step.id] = { ...prev, state: "failed", failures };
    saveRecord();
    setJournal(journal, step, "failed", now(), attempts, error);
    if (failures === SHOW_AFTER_FAILURES)
      addReview(
        journal,
        {
          kind: "step_failed",
          step: step.id,
          text: MIGRATE_SENTENCES.couldNotFinish(step.thing, error),
        },
        now(),
      );
    saveJournal();
    crashPoint(`step:${step.id}:recorded`, env);
    results.push({
      id: step.id,
      thing: step.thing,
      outcome: "failed",
      ran: true,
      failures,
      shown: failures >= SHOW_AFTER_FAILURES,
      error,
    });
  }

  if (reran.length) {
    record.generation += 1;
    journal.reruns.push({ at: now().toISOString(), generation: record.generation, steps: reran });
    while (journal.reruns.length > 50) journal.reruns.shift();
    const things = reran.map((id) => steps.find((s) => s.id === id)?.thing ?? id);
    addReview(
      journal,
      { kind: "older_version", text: MIGRATE_SENTENCES.olderVersion(things) },
      now(),
    );
  }
  const ended = (s: MigrationStep): boolean => {
    const st = record.steps[s.id]?.state;
    return isWell(st) || (st === "unavailable" && s.mayWait === true);
  };
  if (steps.every(ended) && record.format < plan.current) {
    const why = await runHops();
    if (why) {
      saveJournal();
      return hopStopped(why);
    }
  }
  if (steps.every(ended) && record.format === plan.current) record.state = "complete";
  saveRecord();
  saveJournal();
  if (record.state === "complete")
    try {
      expireSchemaBackups({ home: o.home, now: now() });
    } catch {
    }
  return { kind: "ran", state: record.state, generation: record.generation, steps: results, reran };
}

async function verifies(step: MigrationStep, ctx: StepContext): Promise<boolean> {
  try {
    return (await step.verify(ctx)) === true;
  } catch {
    return false;
  }
}

function setJournal(
  j: Journal,
  step: MigrationStep,
  status: JournalStatus,
  at: Date,
  attempts: number,
  error?: string,
): void {
  const data = j.steps[step.id]?.data;
  j.steps[step.id] = {
    status,
    at: at.toISOString(),
    attempts,
    thing: step.thing.slice(0, 200),
    ...(error ? { error: error.slice(0, 2000) } : {}),
    ...(data !== undefined ? { data } : {}),
  };
}

function contextFor(
  step: MigrationStep,
  home: string,
  env: NodeJS.ProcessEnv,
  log: (l: string) => void,
  journal: Journal,
  saveJournal: () => void,
  heldAis: readonly string[] = [],
): StepContext {
  return {
    home,
    env,
    log,
    heldAis,
    data: () => journal.steps[step.id]?.data,
    saveData: (value) => {
      const cur = journal.steps[step.id] ?? {
        status: "started" as const,
        at: new Date().toISOString(),
        attempts: 0,
      };
      journal.steps[step.id] = { ...cur, data: value };
      saveJournal();
    },
    crash: (name) => crashPoint(`step:${step.id}:${name}`, env),
    review: (kind, text) => {
      addReview(journal, { kind, text, step: step.id });
      saveJournal();
    },
  };
}

function fromOf(home: string): string {
  return fs.existsSync(path.join(home, "config.yaml")) || fs.existsSync(path.join(home, "agents"))
    ? "0.2.x"
    : "none";
}


export type CheckResult =
  | { kind: "busy"; holder: string }
  | {
      kind: "checked";
      failed: Array<{ id: string; thing: string }>;
      rebuilt: boolean;
      damaged: boolean;
    };

export async function checkMigration(o: {
  home: string;
  steps?: readonly MigrationStep[];
  version?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}): Promise<CheckResult> {
  const steps = o.steps ?? registeredSteps();
  const env = o.env ?? process.env;
  const version = o.version ?? versionInfo().version;
  const now = o.now ?? (() => new Date());
  const release = acquireLock(runnerLockPath(o.home), "migrate");
  if (!release) {
    const h = readLock(runnerLockPath(o.home));
    return { kind: "busy", holder: holderLabel(h?.role, h?.pid) };
  }
  try {
    assertNotNewer(o.home, version);
    const dv = readDataVersion(o.home, version);
    const jr = readJournal(o.home);
    if (dv.kind === "newer" || jr.kind === "newer") throw new Error("unreachable");
    const damaged = dv.kind === "damaged" || jr.kind === "damaged";
    const scratch = emptyJournal();
    const failed: Array<{ id: string; thing: string }> = [];
    for (const step of steps) {
      const ctx = contextFor(
        step,
        o.home,
        env,
        () => undefined,
        jr.kind === "ok" ? structuredClone(jr.record) : scratch,
        () => undefined,
      );
      ctx.saveData = () => undefined;
      ctx.review = () => undefined;
      if (!(await verifies(step, ctx))) failed.push({ id: step.id, thing: step.thing });
    }
    const missing = dv.kind === "absent" || jr.kind === "absent";
    if (failed.length || !(damaged || missing))
      return { kind: "checked", failed, rebuilt: false, damaged };
    const record = newDataVersion({
      from: dv.kind === "ok" ? dv.record.from : fromOf(o.home),
      myVersion: version,
    });
    if (dv.kind === "ok") {
      record.format = dv.record.format;
      if (dv.record.schema_backups) record.schema_backups = dv.record.schema_backups;
      record.generation = dv.record.generation;
      record.min_reader =
        compareVersions(dv.record.min_reader, record.min_reader) > 0
          ? dv.record.min_reader
          : record.min_reader;
    }
    record.state = "complete";
    for (const s of steps)
      record.steps[s.id] = {
        state:
          dv.kind === "ok" && dv.record.steps[s.id]?.state === "quarantined"
            ? "quarantined"
            : "done",
        failures: 0,
      };
    const journal = jr.kind === "ok" ? jr.record : emptyJournal();
    for (const s of steps)
      setJournal(journal, s, record.steps[s.id]!.state as JournalStatus, now(), 0);
    if (damaged)
      addReview(
        journal,
        {
          kind: "record_rebuilt",
          text: "Baoboo's update record on this computer was damaged and was written again after every check passed.",
        },
        now(),
      );
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    if (dv.kind === "damaged") keepAside(dataVersionPath(o.home), stamp);
    if (jr.kind === "damaged") keepAside(journalPath(o.home), stamp);
    writeDataVersion(o.home, record, env);
    writeJournal(o.home, journal, env);
    return { kind: "checked", failed: [], rebuilt: true, damaged };
  } finally {
    release();
  }
}

function assertNotNewer(home: string, version: string): void {
  const dv = readDataVersion(home, version);
  if (dv.kind === "newer") throw new GateRefusal("newer", newerSentence(dv));
  if (readJournal(home).kind === "newer") throw new GateRefusal("newer", GATE_SENTENCES.newer);
}

function keepAside(file: string, stamp: string): void {
  const copy = `${file}.damaged-${stamp}`;
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  const fd = fs.openSync(copy, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}


export interface MigrationHandle {
  stop(): void;
  idle(): Promise<void>;
}

export type BeforeEngines = (o: {
  home: string;
  env: NodeJS.ProcessEnv;
  out: (line: string) => void;
  steps?: readonly MigrationStep[];
  retryDelaysMs?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => () => void;
}) => Promise<MigrationHandle | void>;

export const migrateBeforeEngines: BeforeEngines = async (o) => {
  const setTimer =
    o.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return () => clearTimeout(t);
    });
  const say = (r: MigrationResult): string[] => {
    if (r.kind !== "ran") return [];
    for (const s of r.steps)
      if (s.shown && s.error)
        o.out(
          `${MIGRATE_SENTENCES.couldNotFinish(s.thing, s.error)}\nBaoboo tries again at its next start.`,
        );
    if (!r.steps.some((s) => s.outcome === "unavailable")) return [];
    return r.steps
      .filter((s) => s.outcome === "unavailable" || s.outcome === "blocked")
      .map((s) => s.id);
  };
  const base = {
    home: o.home,
    env: o.env,
    out: o.out,
    lockHeld: true,
    steps: o.steps,
    retryDelaysMs: o.retryDelaysMs,
  };
  let waiting = say(await runMigration(base));
  let cancel: (() => void) | undefined;
  let stopped = false;
  let inFlight: Promise<void> = Promise.resolve();
  const schedule = (): void => {
    if (stopped || !waiting.length) return;
    cancel = setTimer(() => {
      inFlight = runMigration({ ...base, only: waiting })
        .then((r) => {
          waiting = say(r);
          schedule();
        })
        .catch((e: unknown) =>
          o.out(
            `Baoboo could not try the update again just now. It tries again at its next start.\nDetails: ${msg(e)}`,
          ),
        );
    }, WAIT_RETRY_MS);
  };
  schedule();
  return {
    stop: () => {
      stopped = true;
      cancel?.();
    },
    idle: () => inFlight,
  };
};
