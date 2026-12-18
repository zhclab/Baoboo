# Licensing

The parts of Baoboo that run on your own computer are **source-available** under the **Functional Source License, Version 1.1,
Apache 2.0 Future License** (`FSL-1.1-ALv2`). They are not "open source" in the sense of the Open Source Definition, and we do not
call them that. The Baoboo server, the web and mobile interface and the wallet are not published and not licensed to anyone.

This repository is a one-way export of the parts listed below, made from our private repository. Where this file and the license text differ, the license text wins.

## What is published (license: FSL-1.1-ALv2)

| Path                  | What it is                                                                          |
| --------------------- | ----------------------------------------------------------------------------------- |
| `apps/daemon/`        | The `baoboo` command-line program, the background service, MCP tools, host adapters |
| `apps/daemon/native/` | The source of the native confirmation windows                                       |
| `apps/desktop/`       | The desktop shell (its embedded chat interface is not published, see below)         |
| `packages/protocol/`  | The protocol modules that the programs above bundle                                 |
| `tools/install/`      | The installer                                                                       |

The root `LICENSE` and `LICENSES/FSL-1.1-ALv2.txt` are the same text. Copyright 2026 ZHC Lab Scientific.

No part of this code is under the Apache License 2.0 today. Each version changes to it only as described below.

## What is not published

- the server, the deployment files and the end-to-end tests;
- the web and mobile interface, which the desktop app embeds as a compiled bundle;
- the browser extension;
- the wallet and the other phase-two modules, the written protocol specification, internal runbooks, and the test fake server.

These are not licensed to anyone: all rights reserved. There is no self-hosting edition and no guide for running your own server.

## The license in plain words

- You may read, copy, modify and run the published code for any purpose except a **Competing Use**: making it available to others
  in a commercial product or service that substitutes for Baoboo, or for a product or service we offer using it, or that offers the
  same or substantially similar functionality. Using it inside your own company, for teaching, for research, or for your own
  chats is allowed.
- If you pass the code on, keep the license text (or a link to it) and the copyright notices.
- **Each published version becomes Apache-2.0 on the second anniversary of the day it was made available.** That grant is
  irrevocable and applies version by version: the Apache-2.0 text is kept in `LICENSES/Apache-2.0.txt` for that reason.
- No trademark right comes with it ([TRADEMARKS.md](TRADEMARKS.md)).

Whether a given use is a Competing Use can be a judgement call; ask us at info@heybaoboo.com if you are unsure.

## What the license does not cover

- **Name and logo.** "Baoboo" and the Baoboo logo are trademarks of ZHC Lab Scientific. See [TRADEMARKS.md](TRADEMARKS.md).
- **Third-party dependencies** keep their own licenses: listed in the lockfile and `NOTICE`.
- **Protocol text from the host tools.** Excerpts of Claude Code and Codex file formats in tests and docs are the minimum needed for
  interoperability; those products belong to their vendors.

This file is a plain-language guide, not legal advice.
