// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import assert from "node:assert/strict";

export function assertVerifiedMacDownload(text, command) {
  assert.match(text, /Copy the verified Terminal command.*opening Add your AI\./);
  assert.match(text, /It checks the downloaded bootstrap before running it\./);
  assert.match(text, /To update Baoboo later, use the verified install command again\./);
  assert.doesNotMatch(text, /paste (these|both) (two )?lines|-o install-macos\.sh/i);
  const parts = command.split(" && ");
  const download = parts.findIndex((part) => part.startsWith("/usr/bin/curl "));
  const hash = parts.findIndex((part) => part.endsWith("/usr/bin/shasum -a 256 -c"));
  const signature = parts.findIndex((part) =>
    part.includes("/usr/bin/perl ./verify-bootstrap.pl install-macos.sh install-macos.sh.sig "),
  );
  assert.ok(download >= 0, "download must precede checks");
  assert.match(parts[download], / -o install-macos\.sh\.sig$/);
  assert.equal(hash, download + 1, "verify the bootstrap verifier before using it");
  assert.equal(signature, hash + 1, "require the installer signature before execution");
  assert.equal(parts[signature + 1], "/bin/sh install-macos.sh)");
  assert.equal(parts.length, signature + 2, "no execution fallback after verification failure");
}
