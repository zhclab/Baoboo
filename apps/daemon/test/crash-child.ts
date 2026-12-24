// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { Store } from "../src/core/store.js";
import { downloadNamespaceHooks } from "../src/core/download-namespace.js";
import { saveReceivedFile } from "../src/mcp/received-files.js";
import { assertAiPathAllowed, writeAiFile } from "../src/mcp/files.js";

type Cfg = {
  db: string;
  dest: string;
  base: string;
  ws: string;
  handle: string;
  fileId: string;
  messageId: string;
  conversationId: string;
  data: string;
  noLink: boolean;
  at: "pre-intent" | "intent" | "made" | "created" | "partial" | "verified";
};
const cfg = JSON.parse(process.argv[2]!) as Cfg;
const store = new Store(cfg.db);
if (cfg.noLink) downloadNamespaceHooks.failPublish = "ENOLINK";
const scope = { fileRoots: [cfg.base], workspacesDir: cfg.ws, handle: cfg.handle };
const bytes = Buffer.from(cfg.data, "base64");
const die = (at: Cfg["at"]) => {
  if (cfg.at !== at) return;
  fs.writeSync(1, `crashed:${at}`);
  process.exit(9);
};
let live = false;
let armed = false;
const realWrite = fs.writeSync;
fs.writeSync = ((fd: number, buf: unknown, ...rest: unknown[]) => {
  if (armed && cfg.at === "partial" && fd > 2 && typeof buf !== "string") {
    const b = buf as Uint8Array;
    const off = (rest[0] as number | undefined) ?? 0;
    const len = (rest[1] as number | undefined) ?? b.length - off;
    (realWrite as (...x: unknown[]) => number)(
      fd,
      b,
      off,
      Math.max(1, Math.floor(len / 2)),
      rest[2],
    );
    die("partial");
  }
  return (realWrite as (...x: unknown[]) => number)(fd, buf, ...rest);
}) as typeof fs.writeSync;

await saveReceivedFile({
  store,
  fileId: cfg.fileId,
  folder: path.dirname(cfg.dest),
  known: { messageId: cfg.messageId, conversationId: cfg.conversationId },
  recordCopy: true,
  authorize: () => assertAiPathAllowed(path.dirname(cfg.dest), scope),
  checkTarget: () => assertAiPathAllowed(cfg.dest, scope),
  reuse: async () => undefined,
  publish: async (record) =>
    writeAiFile(cfg.dest, scope, bytes, {
      exclusive: true,
      record: {
        intend: (i) => {
          live = cfg.noLink ? i.staging === undefined : i.staging !== undefined;
          if (live) die("pre-intent");
          record.intend(i);
          if (live) die("intent");
        },
        created: (c) => {
          if (live) die("made");
          record.created(c);
          if (live) die("created");
          armed = live;
        },
        beforePublish: (i) => {
          armed = false;
          record.beforePublish(i);
          if (live) die("verified");
        },
      },
    }),
});
fs.writeSync(1, "finished");
process.exit(0);
