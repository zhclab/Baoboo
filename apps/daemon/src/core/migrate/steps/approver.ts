// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  APPROVER_STATUS_TEXT,
  approverPinFor,
  readApproverPin,
  writeApproverPin,
} from "../../../session-bind/approver-pin.js";
import type { MigrationStep, StepContext } from "../runner.js";
import { MIGRATION_DIR } from "../journal.js";
import { registerOwnSecret } from "../../own-secrets.js";
import { aisOf, aiLabel, assertNotHeld, fsyncFileAndDir, type AiRow } from "./common.js";

const PUB_RE = /^[A-Za-z0-9_-]{43}$/;
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function approvalKeyPublic(dir: string): string | undefined | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, "approval.key"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    const j = JSON.parse(text) as { pkcs8?: unknown };
    if (typeof j.pkcs8 !== "string") return undefined;
    registerOwnSecret(j.pkcs8);
    const der = Buffer.from(j.pkcs8, "base64url");
    if (der.length !== 48 || !der.subarray(0, 16).equals(PKCS8_PREFIX)) return undefined;
    const pub = crypto.createPublicKey(
      crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" }),
    );
    const x = pub.export({ format: "jwk" }).x;
    return typeof x === "string" ? x : undefined;
  } catch {
    return undefined;
  }
}

function pubFile(dir: string): string | undefined | null {
  try {
    const t = fs.readFileSync(path.join(dir, "approval.pub"), "utf8").trim();
    return PUB_RE.test(t) ? t : undefined;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

type Situation =
  | { kind: "nothing" }
  | { kind: "pinned" }
  | { kind: "pin"; pub: string }
  | { kind: "orphan_pub" }
  | { kind: "repair"; tag: string };

function situation(ai: AiRow): Situation {
  const key = approvalKeyPublic(ai.dir);
  const pub = pubFile(ai.dir);
  const pin = readApproverPin(approverPinFor(ai.dir));
  if (key === null && pub === null) return { kind: "nothing" };
  if (key === null || key === undefined || (pub !== null && pub !== key)) {
    if (pub === null) return { kind: "repair", tag: `unreadable-key:${pin.state}` };
    return { kind: "orphan_pub" };
  }
  if (pin.state === "pinned")
    return pin.publicKey === key
      ? { kind: "pinned" }
      : { kind: "repair", tag: `other:${pin.publicKey}:${key}` };
  if (pin.state === "conflict") return { kind: "repair", tag: `conflict:${key}` };
  return { kind: "pin", pub: key };
}

const DataSchema = z.object({ repair: z.record(z.string(), z.string()) }).loose();
const dataOf = (ctx: StepContext): z.infer<typeof DataSchema> => {
  const r = DataSchema.safeParse(ctx.data());
  return r.success ? r.data : { repair: {} };
};

export function approverStep(): MigrationStep {
  return {
    id: "approver",
    thing: "the approval key of your AIs",
    needs: ["backup"],
    verify: (ctx) => {
      const data = dataOf(ctx);
      return aisOf(ctx.home).every((ai) => {
        const s = situation(ai);
        return (
          s.kind === "nothing" ||
          s.kind === "pinned" ||
          (s.kind === "repair" && data.repair[ai.agent.device_id] === s.tag)
        );
      });
    },
    run: (ctx) => {
      const data = dataOf(ctx);
      for (const ai of aisOf(ctx.home)) {
        const s = situation(ai);
        if (s.kind === "nothing" || s.kind === "pinned") continue;
        assertNotHeld(ctx, ai);
        if (s.kind === "pin") {
          if (!writeApproverPin(approverPinFor(ai.dir), s.pub))
            throw new Error(`the approval key of ${aiLabel(ai.agent)} couldn't be saved`);
          ctx.crash(`pinned-${ai.agent.device_id}`);
          continue;
        }
        if (s.kind === "orphan_pub") {
          const qdir = path.join(
            ctx.home,
            MIGRATION_DIR,
            "quarantine",
            "approval",
            ai.agent.device_id,
          );
          fs.mkdirSync(qdir, { recursive: true, mode: 0o700 });
          const target = path.join(qdir, `approval.pub.${Date.now()}`);
          fs.renameSync(path.join(ai.dir, "approval.pub"), target);
          fsyncFileAndDir(target);
          ctx.review(
            "approval_key",
            `The approval key of ${aiLabel(ai.agent)} on this computer was incomplete; the next confirmation window makes a new one.`,
          );
          continue;
        }
        if (data.repair[ai.agent.device_id] !== s.tag) {
          ctx.review("approval_key", `${aiLabel(ai.agent)}: ${APPROVER_STATUS_TEXT.pin_conflict}`);
          data.repair[ai.agent.device_id] = s.tag;
          ctx.saveData(data);
        }
      }
    },
  };
}
