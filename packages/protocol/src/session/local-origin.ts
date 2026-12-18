// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const TASK_ORIGIN_KINDS = ["local_owner", "team", "remote"] as const;
export type TaskOriginKind = (typeof TASK_ORIGIN_KINDS)[number];

export type TaskOrigin =
  | Readonly<{ kind: "local_owner"; root: string }>
  | Readonly<{ kind: "team"; root: string }>
  | Readonly<{ kind: "remote" }>;

const issued = new WeakSet<object>();
function issue<T extends object>(o: T): Readonly<T> {
  const frozen = Object.freeze(o);
  issued.add(frozen);
  return frozen;
}

export function isTaskOrigin(v: unknown): v is TaskOrigin {
  return typeof v === "object" && v !== null && issued.has(v);
}

export const TaskOriginSchema = z.custom<TaskOrigin>(isTaskOrigin, "not a locally recorded origin");

export function carriesTeamAuthority(origin: TaskOrigin): boolean {
  return origin.kind === "local_owner" || origin.kind === "team";
}

export interface RecordedTask {
  readonly task_id: string;
  readonly origin: TaskOrigin;
}

export interface SupervisorOrigins {
  recordLocalOwner(): RecordedTask;
  recordTeamChild(parent_task_id: string): RecordedTask | undefined;
  recordRemote(): RecordedTask;
  lookup(task_id: string): TaskOrigin | undefined;
  forget(task_id: string): void;
}

export function createSupervisorOrigins(opts: { newTaskId: () => string }): SupervisorOrigins {
  const table = new Map<string, TaskOrigin>();
  const used = new Set<string>();
  const record = (make: (task_id: string) => TaskOrigin): RecordedTask => {
    const task_id = opts.newTaskId();
    if (typeof task_id !== "string" || task_id.length < 16 || used.has(task_id))
      throw new Error("newTaskId must return a fresh id");
    used.add(task_id);
    const origin = make(task_id);
    table.set(task_id, origin);
    return Object.freeze({ task_id, origin });
  };
  return Object.freeze({
    recordLocalOwner: () => record((root) => issue({ kind: "local_owner" as const, root })),
    recordTeamChild: (parent_task_id: string) => {
      const parent = table.get(parent_task_id);
      if (!parent) return undefined;
      if (parent.kind === "remote") return record(() => issue({ kind: "remote" as const }));
      return record(() => issue({ kind: "team" as const, root: parent.root }));
    },
    recordRemote: () => record(() => issue({ kind: "remote" as const })),
    lookup: (task_id: string) => table.get(task_id),
    forget: (task_id: string) => void table.delete(task_id),
  });
}
