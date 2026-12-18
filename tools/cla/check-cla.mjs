#!/usr/bin/env node
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const SIGNING_SENTENCE =
  "I have read the Baoboo Contributor License Agreement, version 1.0, and I agree to it.";

const norm = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

export function signedByComment({ author, comments }) {
  if (!Array.isArray(comments)) throw new Error("the comments are not a list");
  if (!Number.isInteger(author?.id)) return false;
  return comments.some((c) => c?.user?.id === author.id && norm(c.body) === SIGNING_SENTENCE);
}

export function readSignatures(text) {
  const data = JSON.parse(text);
  if (!Array.isArray(data.signed) || data.signed.some((x) => typeof x !== "string" || !x.trim()))
    throw new Error("the signature list is not valid");
  return data.signed;
}

export function checkPullRequest({ author, comments, commitAuthors = [], signed = [] }) {
  if (!Array.isArray(commitAuthors) || !Array.isArray(signed))
    throw new Error("the commits or signatures are not a list");
  const login = norm(author?.login).toLowerCase();
  const missing = [];
  if (!login) missing.push("(no pull request author)");
  else {
    if (!signed.some((x) => norm(x).toLowerCase() === login))
      missing.push(`${norm(author.login)} (not in signatures.json)`);
    if (!signedByComment({ author, comments }))
      missing.push(`${norm(author.login)} (no signing comment from this account)`);
  }
  for (const c of commitAuthors) {
    const name = norm(c);
    if (!name) missing.push("(a commit with no GitHub account)");
    else if (name.toLowerCase() !== login)
      missing.push(`${name} (a commit not made by the pull request's author)`);
  }
  return { ok: missing.length === 0, missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const pr = opt("--pull-request");
  const comments = opt("--comments");
  const commits = opt("--commit-authors");
  const signatures = opt("--signatures");
  if (!pr || !comments || !commits || !signatures) {
    console.error(
      "usage: check-cla.mjs --pull-request <pr.json> --comments <comments.json> --commit-authors <file> --signatures <signatures.json>",
    );
    process.exit(2);
  }
  const { user } = JSON.parse(fs.readFileSync(pr, "utf8"));
  const r = checkPullRequest({
    author: { id: user?.id, login: user?.login },
    comments: JSON.parse(fs.readFileSync(comments, "utf8")),
    commitAuthors: fs.readFileSync(commits, "utf8").split("\n").slice(0, -1),
    signed: readSignatures(fs.readFileSync(signatures, "utf8")),
  });
  if (!r.ok) {
    console.error(
      `The contributor agreement check failed (CLA.md): ${r.missing.join(", ")}. To sign, add a comment to this pull request from ` +
        `your own account whose whole text is:\n${SIGNING_SENTENCE}`,
    );
    process.exit(1);
  }
  console.log("The author of this pull request has signed the contributor agreement.");
}
