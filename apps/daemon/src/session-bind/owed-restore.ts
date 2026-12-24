// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { driveAway, gone } from "../core/drive.js";
import type { BindingRecord, InstructionRestore } from "./bind-store.js";
import {
  blockFix,
  restoreEffectsReport,
  rulesFix,
  type EffectsReport,
  type PermissionRestore,
} from "./effects.js";
import { folderEntry, handOverRules, type RulesContext } from "./folder-rules.js";

export interface OwedRestore {
  workdir: string;
  permissions?: PermissionRestore;
  instructions?: InstructionRestore;
}

export const owedFiles = (o: OwedRestore[]): string[] => [
  ...new Set(
    o.flatMap((x) => [x.permissions?.file, x.instructions?.file]).filter((f): f is string => !!f),
  ),
];

export const owedFixes = (o: OwedRestore[]): EffectsReport["left"] => {
  const why = "it could not be changed yet";
  return o.flatMap((x) => [
    ...(x.permissions
      ? [{ file: x.permissions.file, why, edit: rulesFix(x.permissions.file) }]
      : []),
    ...(x.instructions
      ? [{ file: x.instructions.file, why, edit: blockFix(x.instructions.file) }]
      : []),
  ]);
};

function widened(o: OwedRestore, ctx: RulesContext): OwedRestore {
  const p = o.permissions;
  if (!p) return o;
  try {
    const e = folderEntry(ctx, p.file);
    if (e?.holders.some((h) => h.ai === ctx.ai))
      return {
        ...o,
        permissions: {
          ...p,
          rules: [...new Set([...p.rules, ...e.added])],
          createdFile: e.createdFile,
          createdDir: e.createdDir || p.createdDir,
        },
      };
    if (e) handOverRules(ctx, p.file, p.rules);
  } catch {
  }
  return o;
}

export const remembered = (owed: OwedRestore[], ctx?: RulesContext): OwedRestore[] =>
  ctx ? owed.map((o) => widened(o, ctx)) : owed;

function settle(o: OwedRestore, ctx?: RulesContext): OwedRestore | undefined {
  const { permissions } = ctx ? widened(o, ctx) : o;
  const rep = restoreEffectsReport({ restore: { ...o, permissions } }, ctx);
  const still = new Set([...rep.left.map((l) => l.file), ...rep.missing.filter(driveAway)]);
  if (still.size === 0) return undefined;
  return {
    workdir: o.workdir,
    ...(permissions && still.has(permissions.file) ? { permissions } : {}),
    ...(o.instructions && still.has(o.instructions.file) ? { instructions: o.instructions } : {}),
  };
}

export function settleOwed(
  owed: OwedRestore[],
  ctx: RulesContext | undefined,
  binding?: BindingRecord,
): { owed: OwedRestore[]; moved: OwedRestore[]; binding?: BindingRecord } {
  let next = binding;
  let took = false;
  const still: OwedRestore[] = [];
  const moved: OwedRestore[] = [];
  for (const o of owed) {
    let { permissions, instructions } = o;
    const mine = next?.restore.permissions;
    if (next && permissions && mine?.file === permissions.file) {
      next = {
        ...next,
        restore: {
          ...next.restore,
          permissions: {
            ...mine,
            rules: [...new Set([...mine.rules, ...permissions.rules])],
            createdFile: mine.createdFile || permissions.createdFile,
            createdDir: mine.createdDir || permissions.createdDir,
          },
        },
      };
      took = true;
      permissions = undefined;
    }
    if (instructions && next?.restore.instructions?.file === instructions.file)
      instructions = undefined;
    if (!permissions && !instructions) continue;
    const rest = settle({ workdir: o.workdir, permissions, instructions }, ctx);
    if (rest) still.push(rest);
    else if (gone(o.workdir)) moved.push({ workdir: o.workdir, permissions, instructions });
  }
  return { owed: still, moved, ...(took ? { binding: next } : {}) };
}
