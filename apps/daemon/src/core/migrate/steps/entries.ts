// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { baobooCommand, diskListReady, withDiskList } from "../../../adapters/connect.js";
import { entryApps, pointEntriesAtThisProgram, type PointResult } from "../../../commands/tools.js";
import { pointServiceAtThisProgram, type ServiceDeps } from "../../../commands/service.js";
import type { MigrationStep, StepContext } from "../runner.js";
import { aisOf, userHomeOf, type StepDeps } from "./common.js";
import { selfEntry } from "../../buildflags.js";

const ReportedSchema = z.object({ reported: z.array(z.string()) }).loose();
const reportedOf = (ctx: StepContext): string[] => {
  const r = ReportedSchema.safeParse(ctx.data());
  return r.success ? r.data.reported : [];
};

const cmdOf = (ctx: StepContext, d: StepDeps): { command: string; args: string[] } => {
  const c = d.cmd ?? baobooCommand({ env: ctx.env });
  return { command: c.command, args: c.args };
};

const appsOf = (home: string): string[] =>
  entryApps(aisOf(home).flatMap((a) => (a.agent.app ? [a.agent.app] : [])));

const tagOf = (r: PointResult): string => `${r.path}#${r.fingerprint ?? ""}`;

export function entriesStep(d: StepDeps): MigrationStep {
  return {
    id: "entries",
    thing: "the Baoboo tools in your apps",
    needs: ["backup"],
    verify: (ctx) => withDiskList(cmdPaths(ctx, d), () => entriesVerify(ctx)),
    run: (ctx) => withDiskList(cmdPaths(ctx, d), () => entriesRun(ctx)),
  };
  function entriesVerify(ctx: StepContext): boolean {
    {
      const reported = reportedOf(ctx);
      return pointEntriesAtThisProgram({
        userHome: userHomeOf(ctx, d),
        apps: appsOf(ctx.home),
        cmd: cmdOf(ctx, d),
        baobooHome: ctx.home,
        env: ctx.env,
        dryRun: true,
      }).every(
        (r) =>
          r.state === "unchanged" ||
          r.state === "no_entry" ||
          r.state === "not_stdio" ||
          (r.state === "starts_something_else" && reported.includes(tagOf(r))),
      );
    }
  }
  function entriesRun(ctx: StepContext): void {
    {
      const reported = reportedOf(ctx);
      const results = pointEntriesAtThisProgram({
        userHome: userHomeOf(ctx, d),
        apps: appsOf(ctx.home),
        cmd: cmdOf(ctx, d),
        baobooHome: ctx.home,
        env: ctx.env,
      });
      ctx.crash("written");
      for (const r of results.filter((x) => x.state === "starts_something_else")) {
        if (reported.includes(tagOf(r))) continue;
        ctx.review(
          "tool_entry_other",
          `The Baoboo entry in ${r.path} starts a different program, so Baoboo left it alone. If you didn't set that up, remove that entry, then run:\n  baoboo setup`,
        );
        reported.push(tagOf(r));
        ctx.saveData({ reported });
      }
      const rewritten = results.filter((x) => x.state === "rewritten");
      if (rewritten.length)
        ctx.review(
          "tool_entry_updated",
          `The Baoboo tools now start this version in: ${[...new Set(rewritten.map((r) => r.path))].join(", ")}.`,
        );
      const failed = results.filter((x) => x.state === "failed");
      if (failed.length)
        throw new Error(failed.map((f) => `${f.path}: ${f.message ?? "failed"}`).join("; "));
    }
  }
}

const cmdPaths = (ctx: StepContext, d: StepDeps): string[] => {
  const c = cmdOf(ctx, d);
  return [c.command, c.args[0] ?? ""];
};

const noManager = async (): Promise<{ code: number; out: string }> => {
  throw new Error("the migration does not call the service manager");
};

const selfOf = (d: StepDeps, ctx: StepContext): { node: string; script: string } => {
  if (d.self) return d.self;
  const script = selfEntry(ctx.env);
  if (!script) throw new Error("cannot tell where this program is installed");
  return { node: process.execPath, script };
};

export function serviceSelfPaths(d: StepDeps, ctx: StepContext): string[] {
  try {
    const s = selfOf(d, ctx);
    return [s.node, s.script];
  } catch {
    return [];
  }
}

export function readsDiskListAhead(
  step: MigrationStep,
  paths: (ctx: StepContext) => string[],
): MigrationStep {
  const verify = step.verify.bind(step);
  return {
    ...step,
    verify: (ctx) =>
      diskListReady(paths(ctx)) ? verify(ctx) : withDiskList(paths(ctx), () => verify(ctx)),
  };
}

export function serviceStep(d: StepDeps): MigrationStep {
  const deps = (ctx: StepContext): ServiceDeps => ({
    platform: d.platform ?? process.platform,
    userHome: userHomeOf(ctx, d),
    uid: 0,
    env: ctx.env,
    launchctl: noManager,
    systemctl: noManager,
  });
  const self = (ctx: StepContext): { node: string; script: string } => selfOf(d, ctx);
  const point = (ctx: StepContext, dryRun: boolean) =>
    pointServiceAtThisProgram({
      deps: deps(ctx),
      env: ctx.env,
      home: ctx.home,
      self: self(ctx),
      dryRun,
    });
  return {
    id: "service",
    thing: "the login item that starts Baoboo",
    needs: ["backup", "entries"],
    verify: (ctx) =>
      diskListReady(selfPaths(ctx))
        ? serviceVerify(ctx)
        : withDiskList(selfPaths(ctx), () => serviceVerify(ctx)),
    run: (ctx) => withDiskList(selfPaths(ctx), () => serviceRun(ctx)),
  };
  function selfPaths(ctx: StepContext): string[] {
    return serviceSelfPaths(d, ctx);
  }
  function serviceVerify(ctx: StepContext): boolean {
    {
      const r = point(ctx, true);
      if (r.state === "foreign") return reportedOf(ctx).includes(`${r.file}#${r.fingerprint}`);
      return r.state !== "rewritten";
    }
  }
  function serviceRun(ctx: StepContext): void {
    {
      const r = point(ctx, false);
      ctx.crash("written");
      if (r.state === "rewritten")
        ctx.review("login_item", "The login item now starts this version of Baoboo for every AI.");
      if (r.state === "foreign") {
        const reported = reportedOf(ctx);
        const tag = `${r.file}#${r.fingerprint}`;
        if (!reported.includes(tag)) {
          ctx.review(
            "login_item_other",
            `The login item in ${r.file} starts a different program, so Baoboo left it alone. If you didn't set that up, remove that login item, then run:\n  baoboo setup`,
          );
          ctx.saveData({ reported: [...reported, tag] });
        }
      }
    }
  }
}
