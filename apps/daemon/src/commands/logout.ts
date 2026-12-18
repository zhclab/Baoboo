// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId } from "@baoboo/protocol";
import { ConfigStore, selectAgent, serverUrl, workspacesDir } from "../core/config.js";
import { holderLabel, readLock } from "../core/lock.js";
import { claudeConfigDir } from "../core/host-config.js";
import { askForkIdsOf, removeCliHomes } from "../core/local-leftovers.js";
import { ASK_FORKS_FOLDER } from "../tasks/host-facts.js";
import {
  finishInterrupted,
  finishRemoval,
  updateRemovingNote,
  writeRemovingNote,
} from "../core/interrupted.js";
import path from "node:path";
import { nudgeRunner, waitEngineReleased } from "./background-control.js";
import {
  finalRevokeLine,
  flushPendingRevokes,
  pendingKeyFile,
  queuePendingRevoke,
  selfRevoke,
  type SelfRevokeResult,
} from "../core/pending-revokes.js";
import { HomeChangedError } from "../core/home-changed.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { DeviceKeyError, loadDeviceKey } from "../core/keys.js";

export { HomeChangedError };

export async function logoutCommand(o: {
  home: string;
  agent?: string;
  all?: boolean;
  out?: (l: string) => void;
  waitMs?: number;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  requestMs?: number;
  guard?: () => void;
  problems?: (line: string, file?: string) => void;
}): Promise<string[]> {
  const guard = o.guard ?? ((): void => undefined);
  guard();
  const say = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const out = say;
  const problem = (l: string, file?: string): void => {
    o.problems?.(l, file);
    say(l);
  };
  const env = o.env ?? process.env;
  const store = new ConfigStore(o.home);
  const cfg = store.load();
  const server = serverUrl(cfg, env);
  const clientName = `baoboo-daemon/${CLIENT_VERSION}`;
  const finished = await finishInterrupted(o.home, {
    fetch: o.fetch,
    requestMs: o.requestMs,
    clientName,
    env,
  });
  for (const h of finished.removed)
    out(`Finished removing ${formatBaobooId(h)} from this computer: its local data is gone.`);
  guard();
  if (cfg.agents.length === 0 && finished.removed.length > 0)
    return finished.removed.map(formatBaobooId);
  const targets = o.all ? cfg.agents : [selectAgent(cfg, o.agent)];
  await flushPendingRevokes(o.home, {
    fetch: o.fetch,
    requestMs: o.requestMs,
    clientName,
    force: true,
    guard,
  });
  guard();
  const removed: string[] = [];
  for (const a of targets) {
    const name = formatBaobooId(a.handle);
    const dir = store.paths.agentDir(a.device_id);
    const holder = readLock(path.join(dir, "engine.lock"));
    if (holder && holder.role !== "engine")
      throw new Error(
        `Your AI ${name} is in use by ${holder.role === "unknown" ? "another Baoboo program" : holderLabel(holder.role, undefined)}, which is still running. Close it (if it runs in a terminal, press Ctrl-C there), then try again.`,
      );
    const keyFile = path.join(dir, "device.key");
    try {
      loadDeviceKey(keyFile);
    } catch (e) {
      if (e instanceof DeviceKeyError && e.reason === "unreadable")
        throw new Error(
          `Your AI ${name}: this computer's key for it could not be read, so nothing was removed. Make it readable for you only, then try again. To do that, run:\n  ${e.fix ?? `chmod 600 "${keyFile}"`}`,
          { cause: e },
        );
    }
    guard();
    const told: SelfRevokeResult = await selfRevoke({
      server,
      deviceId: a.device_id,
      keyFile,
      fetch: o.fetch,
      requestMs: o.requestMs,
      clientName,
    });
    const final = !told.done && "final" in told ? told.final : undefined;
    guard();
    if (!told.done && !final) {
      try {
        queuePendingRevoke(
          o.home,
          {
            device_id: a.device_id,
            handle: a.handle,
            server,
            last_error: told.reason.slice(0, 300),
          },
          keyFile,
        );
      } catch (e) {
        throw new Error(
          `Baoboo couldn't let the app know about removing ${name}, and couldn't save a note to try again later, so nothing was removed. Check that you're online and this computer has free space, then run this again.`,
          { cause: e },
        );
      }
    }
    const forks0 = askForkIdsOf(dir);
    writeRemovingNote(dir, {
      actor_id: a.actor_id,
      handle: a.handle,
      device_id: a.device_id,
      fork_ids: forks0.ids,
      confirmed: told.done || !!final,
    });
    store.removeAgent(a.device_id);
    if (!holder) await nudgeRunner(o.home);
    guard();
    const confirmed = told.done || !!final;
    updateRemovingNote(dir, { fork_ids: [...new Set([...forks0.ids, ...askForkIdsOf(dir).ids])] });
    if (
      holder &&
      !(await waitEngineReleased(o.home, a.device_id, { out: problem, waitMs: o.waitMs }))
    ) {
      problem(
        `${name} is still finishing what it was working on; its data in ${dir} was kept. It no longer starts here; delete that folder once it has stopped.`,
        dir,
      );
      continue;
    }
    guard();
    for (const f of removeCliHomes(workspacesDir(cfg), a.handle, a.device_id))
      problem(`A folder of ${name} could not be removed: ${f}. Delete it yourself.`, f);
    const claudeDir = claudeConfigDir(env);
    const left = finishRemoval(
      o.home,
      dir,
      {
        v: 1,
        actor_id: a.actor_id,
        handle: a.handle,
        device_id: a.device_id,
        fork_ids: forks0.ids,
        confirmed,
      },
      { env, guard },
    );
    removed.push(name);
    for (const f of left.backupsLeft)
      problem(
        `Baoboo couldn't finish checking or cleaning the backup at ${f}. Copies of ${name}'s messages may still be there. Keep the backup and email info@heybaoboo.com for help.`,
        f,
      );
    if (left.forks.unreadable)
      problem(
        `Baoboo could not read ${name}'s list of the copies of your Claude Code chats it made to answer friends, so they may still be in ${path.join(claudeDir, "projects", ASK_FORKS_FOLDER)}. Delete its files yourself once no other AI on this computer answers friends. To remove that whole folder with the rest of Baoboo, run:\n  baoboo uninstall --delete-keys`,
      );
    if (left.notRemoved.length > 0)
      problem(
        `${left.notRemoved.length} cop${left.notRemoved.length === 1 ? "y" : "ies"} of your Claude Code chats that ${name} made to answer friends could not be removed. Delete the files named ${left.notRemoved.map((i) => `${i}.jsonl`).join(", ")} in ${path.join(claudeDir, "projects")}.`,
      );
    for (const f of left.marksLeft)
      problem(`A file of ${name} could not be removed: ${f}. Delete it yourself.`, f);
    out(
      told.done || final
        ? `Removed ${name} from this computer: its device key and local data in ${dir} are gone.`
        : `Removed ${name} from this computer: its local data in ${dir} is gone. A copy of its device key is kept in ${pendingKeyFile(o.home, a.device_id)} so the removal can be signed later; it is deleted once Baoboo confirms.`,
    );
    out(
      told.done
        ? `Baoboo knows: the app shows ${name} as removed from this computer. The AI and its chats stay in your account; delete it in the app if you no longer need it.`
        : final
          ? `${name}: ${finalRevokeLine(final)}`
          : `Baoboo couldn't let the app know yet. It keeps trying while it runs here; until then the app still lists this computer for ${name}.`,
    );
  }
  return removed;
}
