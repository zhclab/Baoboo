// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isReleaseBuild } from "../core/buildflags.js";
import { tempDir } from "../core/host-paths.js";
import { spawnDarwinListHelper } from "../core/host-spawn.js";

declare const __BAOBOO_LIST_HELPER_SHA256__: string | undefined;
const HELPER = "baoboo-list-helper";
const MAX_EXECUTABLE = 16 * 1024 * 1024;
const MAX_REPLY = 16 * 1024 * 1024;
const MAX_ROWS = 100_000;
const TIMEOUT_MS = 8_000;
const SHA256 = /^[a-f0-9]{64}$/;
const knownErrors = ["request", "refused", "changed", "limit", "io"] as const;
type HelperError = (typeof knownErrors)[number];
type NativeRow = {
  name: string;
  kind: "dir" | "file" | "link" | "other";
  size?: number;
  mtimeMs?: number;
};
export type NativeListing =
  | { kind: "missing" }
  | { kind: "refused"; code: HelperError }
  | { kind: "rows"; leaf: { dev: bigint; ino: bigint }; rows: NativeRow[] };
const refused = (code: HelperError = "io"): NativeListing => ({ kind: "refused", code });
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function parseNativeListReply(bytes: Uint8Array): NativeListing {
  if (!bytes.length) return refused();
  if (bytes.length > MAX_REPLY) return refused("limit");
  let reply: unknown;
  try {
    reply = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return refused();
  }
  if (!object(reply) || reply.v !== 1) return refused();
  if (
    reply.ok === false &&
    Object.keys(reply).length === 3 &&
    knownErrors.includes(reply.code as HelperError)
  )
    return refused(reply.code as HelperError);
  if (
    reply.ok !== true ||
    Object.keys(reply).length !== 4 ||
    !object(reply.leaf) ||
    Object.keys(reply.leaf).length !== 2 ||
    typeof reply.leaf.dev !== "string" ||
    typeof reply.leaf.ino !== "string" ||
    !/^-?(?:0|[1-9][0-9]{0,19})$/.test(reply.leaf.dev) ||
    !/^(?:0|[1-9][0-9]{0,19})$/.test(reply.leaf.ino) ||
    !Array.isArray(reply.rows)
  )
    return refused();
  if (reply.rows.length > MAX_ROWS) return refused("limit");
  const seen = new Set<string>();
  for (const row of reply.rows) {
    if (
      !object(row) ||
      Object.keys(row).some((key) => !["name", "kind", "size", "mtimeMs"].includes(key)) ||
      typeof row.name !== "string" ||
      !row.name ||
      row.name === "." ||
      row.name === ".." ||
      row.name.includes("/") ||
      row.name.includes("\0") ||
      Buffer.byteLength(row.name) > 1024 ||
      seen.has(row.name) ||
      (row.kind !== "dir" && row.kind !== "file" && row.kind !== "link" && row.kind !== "other") ||
      (row.size !== undefined && (!Number.isSafeInteger(row.size) || Number(row.size) < 0)) ||
      (row.mtimeMs !== undefined &&
        (typeof row.mtimeMs !== "number" ||
          !Number.isFinite(row.mtimeMs) ||
          Math.abs(row.mtimeMs) > 8_640_000_000_000_000))
    )
      return refused();
    seen.add(row.name);
  }
  return {
    kind: "rows",
    leaf: { dev: BigInt(reply.leaf.dev), ino: BigInt(reply.leaf.ino) },
    rows: reply.rows as NativeRow[],
  };
}

async function sourcePin(bin: string): Promise<string | undefined> {
  const handle = await fs.open(
    path.join(path.dirname(bin), "SOURCE.sha256"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const bytes = Buffer.alloc(8193);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (!(await handle.stat()).isFile() || bytesRead >= bytes.length) return undefined;
    const pins = [
      ...bytes
        .subarray(0, bytesRead)
        .toString("utf8")
        .matchAll(/^([a-f0-9]{64})[ \t]+(?:\.\/)?prebuilt\/baoboo-list-helper[ \t]*$/gm),
    ];
    return pins.length === 1 ? pins[0]?.[1] : undefined;
  } finally {
    await handle.close();
  }
}

async function pinnedBytes(bin: string, digest: string): Promise<Buffer | undefined> {
  if (!SHA256.test(digest)) return undefined;
  const handle = await fs.open(
    bin,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !(stat.mode & 0o111) || stat.size < 1 || stat.size > MAX_EXECUTABLE)
      return undefined;
    const bytes = Buffer.alloc(stat.size + 1);
    let read = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
      if (read === bytes.length) return undefined;
    }
    if (read !== stat.size) return undefined;
    const body = bytes.subarray(0, read);
    return createHash("sha256").update(body).digest("hex") === digest ? body : undefined;
  } finally {
    await handle.close();
  }
}

function runListing(stage: string, rootFd: number, components: string[]): Promise<NativeListing> {
  return new Promise((resolve) => {
    const child = spawnDarwinListHelper(stage, rootFd);
    const { stdin, stdout } = child;
    if (!stdin || !stdout) {
      child.on("error", () => undefined);
      child.kill("SIGKILL");
      resolve(refused());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: HelperError | undefined;
    const stop = (code: HelperError = "io") => {
      if (failure !== undefined) return;
      failure = code;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(stop, TIMEOUT_MS);
    stdout.on("data", (bytes: Buffer) => {
      if (failure !== undefined) return;
      size += bytes.length;
      if (size > MAX_REPLY) stop("limit");
      else chunks.push(bytes);
    });
    stdout.on("error", () => stop());
    stdin.on("error", () => stop());
    child.on("error", () => {
      failure ??= "io";
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve(
        status === 0 && failure === undefined
          ? parseNativeListReply(Buffer.concat(chunks, size))
          : refused(failure),
      );
    });
    stdin.end(JSON.stringify({ v: 1, components }));
  });
}

export async function readNativeListing(
  rootFd: number,
  components: string[],
  options: { ownDir?: string; release?: boolean; sha256?: string } = {},
): Promise<NativeListing> {
  const dir = options.ownDir ?? path.dirname(fileURLToPath(import.meta.url));
  const sha =
    options.sha256 ??
    (typeof __BAOBOO_LIST_HELPER_SHA256__ !== "undefined"
      ? __BAOBOO_LIST_HELPER_SHA256__
      : undefined);
  const release = options.release ?? isReleaseBuild();
  const bundled = release || sha !== undefined;
  const bin = path.resolve(
    dir,
    bundled ? "../native" : "../../native/list-helper/prebuilt",
    HELPER,
  );
  try {
    const st = await fs.lstat(bin);
    if (!st.isFile()) return refused();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : refused();
  }
  let stage: string | undefined;
  try {
    const digest = bundled ? sha : await sourcePin(bin);
    const bytes = digest ? await pinnedBytes(bin, digest) : undefined;
    if (!bytes) return refused();
    stage = await fs.mkdtemp(path.resolve(tempDir(), "baoboo-list-"));
    const executable = path.join(stage, HELPER);
    await fs.writeFile(executable, bytes, { flag: "wx", mode: 0o500 });
    return await runListing(stage, rootFd, components);
  } catch {
    return refused();
  } finally {
    if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}
