// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  SIGNING_SENTENCE,
  checkPullRequest,
  readSignatures,
  signedByComment,
} from "./check-cla.mjs";

describe("the contributor agreement check (the signature is a comment on the pull request)", () => {
  const SIGN = SIGNING_SENTENCE;
  it("passes when the author signed, in any letter case of the login (matched by id)", () => {
    expect(
      checkPullRequest({
        author: { id: 7, login: "Ann" },
        comments: [{ user: { id: 7, login: "ann" }, body: SIGN }],
        commitAuthors: ["ann"],
        signed: ["ANN"],
      }).ok,
    ).toBe(true);
  });
  it("names an author who has not signed", () => {
    expect(checkPullRequest({ author: { id: 7, login: "eve" }, comments: [] }).missing).toEqual([
      "eve (not in signatures.json)",
      "eve (no signing comment from this account)",
    ]);
  });
  it("refuses a pull request with no author", () => {
    expect(
      checkPullRequest({
        author: { id: undefined, login: "" },
        comments: [{ user: { id: undefined, login: "" }, body: SIGN }],
      }).ok,
    ).toBe(false);
  });
  it("refuses damaged comment data", () => {
    expect(() =>
      checkPullRequest({ author: { id: 7, login: "ann" }, comments: "not a list" }),
    ).toThrow();
  });
});

describe("the agreement is signed by the author's own comment on the pull request, never by commit metadata", () => {
  const author = { id: 101, login: "ann" };
  const SIGN = SIGNING_SENTENCE;
  it("the author's own comment with the sentence signs this pull request", () => {
    expect(
      signedByComment({ author, comments: [{ user: { id: 101, login: "ann" }, body: SIGN }] }),
    ).toBe(true);
  });
  it("the sentence from someone else does not sign for the author", () => {
    expect(
      signedByComment({ author, comments: [{ user: { id: 202, login: "bob" }, body: SIGN }] }),
    ).toBe(false);
  });
  it("a renamed account is matched by its id, not its login", () => {
    expect(
      signedByComment({ author, comments: [{ user: { id: 999, login: "ann" }, body: SIGN }] }),
    ).toBe(false);
  });
  it("a comment that only quotes or changes the sentence does not sign", () => {
    for (const body of [`> ${SIGN}`, SIGN.replace("agree", "disagree"), `I will not say: ${SIGN}`])
      expect(
        signedByComment({ author, comments: [{ user: { id: 101, login: "ann" }, body }] }),
      ).toBe(false);
  });
  it("commit metadata can refuse but never sign: a commit list naming a signed person does not sign for the author", () => {
    expect(
      checkPullRequest({ author, comments: [], commitAuthors: ["ann"], signed: ["ann"] }).ok,
    ).toBe(false);
  });
});

describe("the signature is tied to the GitHub account of the author", () => {
  const author = { id: 101, login: "ann" };
  const own = [{ user: { id: 101, login: "ann" }, body: SIGNING_SENTENCE }];
  it("passes only with all three: listed in signatures.json, signed by own comment, every commit the author's", () => {
    expect(
      checkPullRequest({ author, comments: own, commitAuthors: ["ann", "Ann"], signed: ["ann"] })
        .ok,
    ).toBe(true);
  });
  it("an author not in signatures.json fails, even with the comment", () => {
    expect(
      checkPullRequest({ author, comments: own, commitAuthors: ["ann"], signed: ["bob"] }).ok,
    ).toBe(false);
  });
  it("a commit by someone else fails, even when that person signed", () => {
    const r = checkPullRequest({
      author,
      comments: own,
      commitAuthors: ["mallory"],
      signed: ["ann", "mallory"],
    });
    expect(r.ok).toBe(false);
    expect(r.missing.join()).toMatch(/mallory \(a commit not made by the pull request's author\)/);
  });
  it("a commit no GitHub account matches fails", () => {
    expect(
      checkPullRequest({ author, comments: own, commitAuthors: [""], signed: ["ann"] }).ok,
    ).toBe(false);
  });
  it("a damaged signature list fails", () => {
    expect(() => readSignatures('{"signed":"ann"}')).toThrow();
  });
});
