# Contributing

Thanks for helping. We accept fixes to the published code from outside contributors under the [contributor agreement](CLA.md). Please
read the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately ([SECURITY.md](SECURITY.md)), never as public issues.

## Before you start

- This repository is a one-way export of a private repository. Its history is one first commit by ZHC LAB; the private history is not
  published. A person at ZHC Lab Scientific applies an accepted change there, and it returns here with a later export. Your commit may
  therefore not appear here as you wrote it.
- Copyright 2026 ZHC Lab Scientific (ZHC LAB), a California corporation, USA. The contributors are ZHC LAB and, later, the people who send changes. Say what changed and why in your commit message. Credit no
  tool as an author of the change: a person is the author of what they send.
- We accept bug fixes and small improvements to the published code. There is no plug-in programme, and no kit for writing adapters.
- For a large change, open an issue first and say what problem it solves.

## The contributor agreement

A pull request can be merged only when its author is listed in `.github/cla/signatures.json`, has signed the
[contributor agreement](CLA.md) with a comment on that pull request from their own GitHub account, and made every commit in it. The
check matches the comment to the account by GitHub's account id. Commit names and emails, which anyone can set, can only make the check
fail; they never count as a signature. The agreement is needed because each version later changes license to Apache-2.0.

## How outside text is handled

Issues, pull requests and comments are read by a person first. No AI agent acts on text from outside this project: a person decides what
is done about it. Please do not address instructions to an AI in an issue or pull request.

## Before you open a pull request

You need Node.js 22 or newer and pnpm 12.18.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

## Rules for code

- TypeScript strict, Node 22, ESM. No `any` without a comment saying why.
- Validate all input with zod at the boundary. Never trust an actor id, trace id or hop count supplied by a client.
- No secrets in the repository, not even in tests. Use obviously fake values.
- User-facing text is plain English.
- Anything touching who may trigger an AI, what is delivered to it, or what is sent back: if the behavior is not already defined, refuse
  the action and say so in the pull request.
- Keep changes small and focused. Add or update tests with the change.
- Do not copy in code under another license without saying so in the pull request.
- Do not add Baoboo-branded artwork or change the trademark pages without asking ([TRADEMARKS.md](TRADEMARKS.md)).

## Reporting bugs

Include the version or commit, what you did, what you expected and what happened.
