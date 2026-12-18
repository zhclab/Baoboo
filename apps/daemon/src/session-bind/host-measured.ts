// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import path from "node:path";
import {
  verifyHostMeasured,
  type HostMeasuredFailure,
  type MeasuredBody,
  type MeasuredEntry,
} from "@baoboo/protocol/host-measured";
import { pinnedMeasureKeys } from "../core/release-sig.js";
import {
  readTextOrUnreadable,
  withFileLock,
  withFileLockAsync,
  writeDurable,
} from "./grants-files.js";
import { sinceFor } from "./host-rules-base.js";
import { anchorRoot } from "./roster-anchor.js";

export type { HostMeasuredFailure, MeasuredEntry } from "@baoboo/protocol/host-measured";

export const HOST_MEASURED_FILE = "host-measured.json";
export const HOST_MEASURED_LOCK_FILE = "host-measured.lock";

export function hostMeasuredWitnessFile(dataDir: string, root: string): string {
  return path.join(
    root,
    "host-measured",
    `${crypto.createHash("sha256").update(path.resolve(dataDir)).digest("hex").slice(0, 16)}.json`,
  );
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function atIssue(envelope: unknown, keys: readonly string[]): MeasuredBody | undefined {
  let issued: Date | undefined;
  try {
    const p = (envelope as { payload?: unknown } | null)?.payload;
    if (typeof p === "string") {
      const b = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as { issued_at?: unknown };
      if (typeof b.issued_at === "string" && Number.isFinite(Date.parse(b.issued_at)))
        issued = new Date(b.issued_at);
    }
  } catch {
    return undefined;
  }
  if (!issued) return undefined;
  const r = verifyHostMeasured(envelope, { publicKeys: keys, now: issued, minSerialExclusive: 0 });
  return r.ok ? r.body : undefined;
}

export interface MeasuredState {
  known: boolean;
  entries: MeasuredEntry[];
}

export class HostMeasuredStore {
  private readonly file: string;
  private readonly witnessFile: string | undefined;
  private readonly lockFile: string;
  private readonly keys: readonly string[];
  private readonly lockWaitMs: number;
  constructor(
    dataDir: string,
    o: {
      publicKeys?: readonly string[];
      witnessDir?: string | null;
      lockWaitMs?: number;
    } = {},
  ) {
    this.file = path.join(dataDir, HOST_MEASURED_FILE);
    this.lockFile = path.join(dataDir, HOST_MEASURED_LOCK_FILE);
    this.keys = o.publicKeys ?? pinnedMeasureKeys();
    this.lockWaitMs = o.lockWaitMs ?? 10_000;
    const root = o.witnessDir === null ? undefined : (o.witnessDir ?? anchorRoot());
    this.witnessFile = root ? hostMeasuredWitnessFile(dataDir, root) : undefined;
  }

  get enabled(): boolean {
    return this.keys.length > 0;
  }

  private read(): {
    known: boolean;
    highWater: number;
    latest?: { envelope: unknown; body: MeasuredBody };
  } {
    let highWater = 0;
    let latest: { envelope: unknown; body: MeasuredBody } | undefined;
    const look = (file: string | undefined): "absent" | "damaged" | "ok" => {
      if (!file) return "absent";
      const text = readTextOrUnreadable(file);
      if (text === undefined) return "absent";
      let v: unknown;
      try {
        v = JSON.parse(text) as unknown;
      } catch {
        return "damaged";
      }
      if (
        !isObj(v) ||
        v.v !== 1 ||
        !Number.isSafeInteger(v.highWater) ||
        (v.highWater as number) < 0
      )
        return "damaged";
      highWater = Math.max(highWater, v.highWater as number);
      if (v.latest !== undefined) {
        const body = atIssue(v.latest, this.keys);
        if (body && (!latest || body.serial > latest.body.serial))
          latest = { envelope: v.latest, body };
      }
      return "ok";
    };
    const main = look(this.file);
    const witness = look(this.witnessFile);
    const known = !(
      main === "damaged" ||
      witness === "damaged" ||
      (main === "absent" && witness === "ok")
    );
    return { known, highWater, ...(latest ? { latest } : {}) };
  }

  highWater(): number {
    return this.read().highWater;
  }

  apply(envelope: unknown, now: Date): { ok: true } | { ok: false; reason: HostMeasuredFailure } {
    try {
      return withFileLock(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the measured app versions list is being written",
        },
        () => this.applyLocked(envelope, now),
      );
    } catch {
      return { ok: false, reason: "busy" };
    }
  }

  async applyAsync(
    envelope: unknown,
    now: Date,
  ): Promise<{ ok: true } | { ok: false; reason: HostMeasuredFailure }> {
    try {
      return await withFileLockAsync(
        this.lockFile,
        {
          now: () => Date.now(),
          waitMs: this.lockWaitMs,
          busy: "the measured app versions list is being written",
        },
        () => this.applyLocked(envelope, now),
      );
    } catch {
      return { ok: false, reason: "busy" };
    }
  }

  private applyLocked(
    envelope: unknown,
    now: Date,
  ): { ok: true } | { ok: false; reason: HostMeasuredFailure } {
    const st = this.read();
    const r = verifyHostMeasured(envelope, {
      publicKeys: this.keys,
      now,
      minSerialExclusive: sinceFor(st),
    });
    if (!r.ok) return r;
    const env = envelope as { payload: string; sig: string };
    const place = JSON.stringify({
      v: 1,
      highWater: r.body.serial,
      latest: { payload: env.payload, sig: env.sig },
    });
    if (this.witnessFile)
      try {
        writeDurable(this.witnessFile, place);
      } catch {
      }
    writeDurable(this.file, place);
    return { ok: true };
  }

  state(now: Date): MeasuredState {
    if (!this.enabled) return { known: true, entries: [] };
    const st = this.read();
    if (!st.known) return { known: false, entries: [] };
    if (!st.latest || st.latest.body.serial !== st.highWater) return { known: true, entries: [] };
    const r = verifyHostMeasured(st.latest.envelope, {
      publicKeys: this.keys,
      now,
      minSerialExclusive: st.highWater - 1,
    });
    return { known: true, entries: r.ok ? r.body.entries : [] };
  }
}
