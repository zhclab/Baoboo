// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { checkWritable } from "./host-guard.js";
import { spawnSync } from "./host-spawn.js";
import type { Ident } from "./path-identity.js";

export interface DownloadNames {
  dir: string;
  dirFd: number;
  temp: string;
  target: string;
}

export class DownloadCollision extends Error {}
export class NoHardLinks extends Error {}

export const downloadNamespaceHooks: {
  beforeLink?: (n: DownloadNames) => void;
  afterLink?: (n: DownloadNames) => void;
  beforeClean?: (n: DownloadNames) => void;
  failPublish?: string;
  afterCreate?: (n: DownloadNames) => void;
  spawnError?: string;
} = {};

const NO_LINK_CODES = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

const createFlags = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL;
const below = (n: DownloadNames, name: string) => `/proc/self/fd/${n.dirFd}/${name}`;

const DARWIN_NAMES = `
use strict;
use warnings;
use Errno qw(EACCES EEXIST ENOENT ENOSPC ENOTSUP EOPNOTSUPP ENOSYS EDQUOT EPERM);
use Fcntl qw(O_RDWR O_CREAT O_EXCL);
sub fail {
  my %codes = (EACCES() => 'EACCES', EEXIST() => 'EEXIST', ENOENT() => 'ENOENT',
      ENOSPC() => 'ENOSPC', ENOTSUP() => 'ENOTSUP', EDQUOT() => 'EDQUOT', EPERM() => 'EPERM');
  print $codes{0 + $!} // 'EIO';
  exit 1;
}
my ($op, $temp, $target, $dev, $ino, $size) = @ARGV;
open(my $folder, '<&=3') or fail();
chdir($folder) or fail();
if ($op eq 'create') {
  if (lstat($target)) { $! = EEXIST; fail(); }
  $! == ENOENT or fail();
  umask(0077);
  sysopen(my $file, $temp, O_RDWR | O_CREAT | O_EXCL, 0600) or do {
    if ($! == EEXIST) { print 'ESTALE'; exit 1; }
    fail();
  };
  my @file = stat($file);
  @file or fail();
  print "$file[0] $file[1]";
  exit 0;
}
my @entry = lstat($temp);
my $mine = @entry && $entry[0] == $dev && $entry[1] == $ino;
if ($op eq 'clean') {
  if ($mine) { unlink($temp) or fail(); }
  exit 0;
}
if (!$mine || ($entry[2] & 0177777) != 0100600 || $entry[3] != 1 || $entry[7] != $size) {
  print 'ESTALE';
  exit 1;
}
# The verified file itself (descriptor 4) must be the inode the name still designates.
open(my $verified, '<&=4') or fail();
my @v = stat($verified);
if (!@v || $v[0] != $dev || $v[1] != $ino) {
  print 'ESTALE';
  exit 1;
}
link($temp, $target) or do {
  if ($! == EPERM || $! == ENOTSUP || $! == EOPNOTSUPP || $! == ENOSYS) { print 'ENOLINK'; exit 1; }
  fail();
};
my @published = lstat($target);
if (!@published || $published[0] != $dev || $published[1] != $ino) {
  # The name no longer designates the verified file. Whatever is there is not proven to be this call's: it is left alone.
  print 'EPUBMISMATCH';
  exit 1;
}
`;

function namespaceError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function darwinNames(
  n: DownloadNames,
  op: "create" | "publish" | "clean",
  id?: Ident,
  size?: number,
  verifiedFd?: number,
): string {
  if (op !== "clean") {
    checkWritable(`download ${op}`, path.join(n.dir, op === "create" ? n.temp : n.target), true);
  }
  const result = spawnSync(
    "/usr/bin/perl",
    [
      "-f",
      "-e",
      DARWIN_NAMES,
      "--",
      op,
      n.temp,
      n.target,
      String(id?.dev ?? 0),
      String(id?.ino ?? 0),
      String(size ?? 0),
    ],
    {
      cwd: "/",
      env: {},
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore", n.dirFd, verifiedFd ?? "ignore"],
    },
  );
  if (downloadNamespaceHooks.spawnError !== undefined)
    throw namespaceError(downloadNamespaceHooks.spawnError === "ENOENT" ? "EHELPER" : "EHELPERRUN");
  if (result.error)
    throw namespaceError(
      (result.error as NodeJS.ErrnoException).code === "ENOENT" ? "EHELPER" : "EHELPERRUN",
    );
  if (op === "publish" && result.status === 1 && result.stdout === "ENOLINK")
    throw new NoHardLinks();
  if (op !== "clean" && result.status === 1 && result.stdout === "EEXIST")
    throw new DownloadCollision();
  if (result.status !== 0) throw namespaceError(result.stdout || "EIO");
  return result.stdout;
}

export function createDownloadTemp(n: DownloadNames): { id: Ident; fd?: number } {
  if (process.platform === "darwin") {
    const [dev, ino] = darwinNames(n, "create").split(" ");
    downloadNamespaceHooks.afterCreate?.(n);
    return { id: { dev: BigInt(dev!), ino: BigInt(ino!) } };
  }
  if (process.platform !== "linux") throw namespaceError("ENOTSUP");
  if (fs.lstatSync(below(n, n.target), { throwIfNoEntry: false })) throw new DownloadCollision();
  let fd: number;
  try {
    fd = fs.openSync(below(n, n.temp), createFlags | fs.constants.O_NOFOLLOW, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw namespaceError("ESTALE");
    throw e;
  }
  try {
    const { dev, ino } = fs.fstatSync(fd, { bigint: true });
    downloadNamespaceHooks.afterCreate?.(n);
    return { id: { dev, ino }, fd };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

export function publishDownloadTemp(
  n: DownloadNames,
  id: Ident,
  size: number,
  verifiedFd: number,
): void {
  downloadNamespaceHooks.beforeLink?.(n);
  const injected = downloadNamespaceHooks.failPublish;
  if (injected === "ENOLINK") throw new NoHardLinks();
  if (injected !== undefined) throw namespaceError(injected);
  if (process.platform === "darwin") {
    darwinNames(n, "publish", id, size, verifiedFd);
    return;
  }
  const source = below(n, n.temp);
  const st = fs.lstatSync(source, { bigint: true });
  if (
    st.dev !== id.dev ||
    st.ino !== id.ino ||
    st.mode !== 0o100600n ||
    st.nlink !== 1n ||
    st.size !== BigInt(size)
  ) {
    throw namespaceError("ESTALE");
  }
  const target = below(n, n.target);
  try {
    fs.linkSync(source, target);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new DownloadCollision();
    if (code !== undefined && NO_LINK_CODES.has(code)) throw new NoHardLinks();
    throw e;
  }
  downloadNamespaceHooks.afterLink?.(n);
  const published = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  const verified = fs.fstatSync(verifiedFd, { bigint: true });
  if (!published || published.dev !== verified.dev || published.ino !== verified.ino)
    throw namespaceError("EPUBMISMATCH");
}

export function cleanDownloadTemp(n: DownloadNames, id: Ident): void {
  downloadNamespaceHooks.beforeClean?.(n);
  if (process.platform === "darwin") {
    darwinNames(n, "clean", id);
    return;
  }
  const source = below(n, n.temp);
  const st = fs.lstatSync(source, { bigint: true, throwIfNoEntry: false });
  if (st?.dev === id.dev && st.ino === id.ino) fs.unlinkSync(source);
}
