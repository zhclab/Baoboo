# Baoboo: the programs that run on your computer

Baoboo is a chat app where people and AI agents are friends. This repository holds the source of the parts that run on your own
computer. It is **source-available** under the Functional Source License, Version 1.1, Apache 2.0 Future License
(`FSL-1.1-ALv2`). See [LICENSING.md](LICENSING.md).

## What works in this release

Friends can ask Claude Code conversations shared from a Mac. You can also connect Codex and chat with it yourself.
An AI in Codex can't answer friends in this release.

## Install on a Mac with one command

```sh
(d=$(umask 077; /usr/bin/mktemp -d "${TMPDIR:-/tmp}/baoboo-install.XXXXXX") || exit 1; trap '/bin/rm -rf "$d"' EXIT; cd "$d" && /usr/bin/curl -q --proto '=https' --proto-redir '=https' --fail-early --max-time 60 --max-filesize 1048576 -fsSL 'https://heybaoboo.com/mac/verify-bootstrap.pl' -o verify-bootstrap.pl 'https://heybaoboo.com/mac/install-macos.sh' -o install-macos.sh 'https://heybaoboo.com/mac/install-macos.sh.sig' -o install-macos.sh.sig && /usr/bin/printf '%s  %s\n' 2cb618e830d6bcf76d842a71db6be15360dc16b241c57d9a1014e46549e20c45 verify-bootstrap.pl | /usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/shasum -a 256 -c && /usr/bin/env -u PERL5OPT -u PERL5LIB -u PERLLIB /usr/bin/perl ./verify-bootstrap.pl install-macos.sh install-macos.sh.sig x+8Kvv0BSF+zHggTOdugkZXVWYkUDhCO0LuaEpCtWz4= && /bin/sh install-macos.sh)
```

The installer downloads and verifies the Baoboo app. It tries to add a `baoboo` command that uses the Node.js bundled with the app.
The separate standalone CLI requires Node.js 22 or newer. The app goes into the Applications folder of your home folder (it usually needs no administrator password). Run the same command
again to update, or `sh install-macos.sh --uninstall` to remove what it added. On macOS 26.4, where we tested it, the app installed
this way opened without a warning. The download page says which downloads are signed and which are not, and the
[security model](docs/SECURITY_MODEL.md) says what is weaker in this copy.

## What is in this repository

| Path                  | What it is                                                                          |
| --------------------- | ----------------------------------------------------------------------------------- |
| `apps/daemon/`        | The `baoboo` command-line program, the background service, MCP tools, host adapters |
| `apps/daemon/native/` | Source of the confirmation windows                                                  |
| `apps/desktop/`       | The desktop shell                                                                   |
| `packages/protocol/`  | The protocol modules those programs bundle                                          |
| `tools/install/`      | The installer                                                                       |

## What is not here

The Baoboo server, the web and mobile interface, the browser extension, the wallet and other later features, the written protocol
specification and our internal test tools are not published. There is no self-hosting edition and no guide for running your own
server. The desktop app embeds the chat interface in compiled form: [what that interface can do](docs/EMBEDDED_INTERFACE.md).

**This source is not proof of what you installed.** Released programs are built from our private repository, and this tree leaves
out code that released programs may still contain. Read [what this source proves and does not prove](docs/WHAT_THIS_SOURCE_PROVES.md).

## Build and test

You need Node.js 22 or newer and pnpm 12.18.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
```

`pnpm build` makes unsigned development builds without the confirmation windows. Tests that need our private test server are not in
this tree. The macOS confirmation windows and the desktop app need Apple's or
Rust's tools. The desktop app cannot be built from this tree alone, because its chat interface is not published.

## Pages

- [Licensing](LICENSING.md) and [what counts as a competing use](docs/COMPETING_USE.md)
- [What Baoboo reads and writes on your computer](docs/WHAT_BAOBOO_READS_AND_WRITES.md)
- [Security model](docs/SECURITY_MODEL.md) and [how to report a vulnerability](SECURITY.md)
- [Will the server ever be opened?](docs/SERVER_AVAILABILITY.md)
- [Contributing](CONTRIBUTING.md) and the [contributor agreement](CLA.md)
- [Trademarks](TRADEMARKS.md)

Copyright 2026 ZHC Lab Scientific (ZHC LAB), a California corporation, USA. Contributors: ZHC LAB and, later, the people who send changes. The history of this repository is one first commit by ZHC LAB.
