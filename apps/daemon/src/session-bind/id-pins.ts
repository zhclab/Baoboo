// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export const ID_PINS_FILE = "baoboo-id-pins.json";

export type PinCheck =
  | { ok: true }
  | { ok: false; why: "account_has_other_id" | "id_has_other_account"; pinned: string }
  | { ok: false; why: "pins_unreadable"; pinned: "" };

interface PinFile {
  v: 1;
  ids: Record<string, string>;
}

export function pinsUnreadableNotice(file: string): string {
  return `Baoboo can't read its list of your friends' Baoboo IDs (${file}), so friends' messages are turned away for now. If you didn't touch that file, keep a copy of it so it can be checked. To start the list fresh, move the file somewhere else; Baoboo then trusts the Baoboo IDs it sees next.`;
}

const UNREADABLE: PinCheck = { ok: false, why: "pins_unreadable", pinned: "" };

const digits = (h: string): string => h.replace(/\D/g, "");

export class IdPins {
  private readonly file: string;

  constructor(agentDir: string) {
    this.file = path.join(agentDir, ID_PINS_FILE);
  }

  private load(): PinFile | "damaged" {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? { v: 1, ids: {} } : "damaged";
    }
    try {
      const j = JSON.parse(raw) as Partial<PinFile> | null;
      if (!j || j.v !== 1 || !j.ids || typeof j.ids !== "object" || Array.isArray(j.ids))
        return "damaged";
      const ids: Record<string, string> = {};
      for (const [k, v] of Object.entries(j.ids)) {
        if (typeof v !== "string" || !/^[0-9]+$/.test(v)) return "damaged";
        ids[k] = v;
      }
      return { v: 1, ids };
    } catch {
      return "damaged";
    }
  }

  get path(): string {
    return this.file;
  }

  all(): Record<string, string> | "unreadable" {
    const p = this.load();
    return p === "damaged" ? "unreadable" : { ...p.ids };
  }

  unreadable(): boolean {
    return this.load() === "damaged";
  }

  private save(p: PinFile): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(p), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  check(actorId: string, handle: string | undefined): PinCheck {
    return this.judge(this.load(), actorId, handle);
  }

  see(pairs: Array<{ actorId: string; handle: string | undefined }>): PinCheck[] {
    const p = this.load();
    if (p === "damaged") return pairs.map(() => UNREADABLE);
    let changed = false;
    const out = pairs.map(({ actorId, handle }) => {
      const r = this.judge(p, actorId, handle);
      const a = actorId.toLowerCase();
      const h = digits(handle ?? "");
      if (r.ok && h && p.ids[a] === undefined) {
        p.ids[a] = h;
        changed = true;
      }
      return r;
    });
    if (changed) {
      try {
        this.save(p);
      } catch {
      }
    }
    return out;
  }

  private judge(p: PinFile | "damaged", actorId: string, handle: string | undefined): PinCheck {
    if (p === "damaged") return UNREADABLE;
    const a = actorId.toLowerCase();
    const h = digits(handle ?? "");
    if (!a || !h) return { ok: true };
    const mine = p.ids[a];
    if (mine !== undefined && mine !== h)
      return { ok: false, why: "account_has_other_id", pinned: mine };
    for (const [other, id] of Object.entries(p.ids))
      if (id === h && other !== a) return { ok: false, why: "id_has_other_account", pinned: other };
    return { ok: true };
  }
}
