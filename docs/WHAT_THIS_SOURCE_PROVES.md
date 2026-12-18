# What this source proves, and what it does not

Publishing source does not by itself show that the program you installed is the same code. Here is exactly where this repository
stands.

## What you can check

- You can read the code in this repository, build it and run its tests.
- You can read how the programs in this repository handle your files, keys and messages.

## What you cannot check

- **You cannot verify a released program against this source.** Released programs are built from our private repository, not from
  this one. We do not publish reproducible builds or build provenance for them.
- **Released programs can differ from this tree.** This tree is a one-way export. It leaves out modules for later features that are not available in this release, such as
  the wallet, tips, moments, schedules and usage tools. The release CLI and desktop helper use stubs for those modules. The service keeps those features off.
- **The desktop app embeds a chat interface whose source is not published.** See
  [what that interface can do](EMBEDDED_INTERFACE.md).
- **The server is not published.** Nothing here shows how the Baoboo service behaves. The [security model](SECURITY_MODEL.md) says
  what the programs on your computer do not trust the server with, and what they must trust it with.
- **The tests here are a subset.** Tests that need our private test server, and tests that hold private recordings, are not in this tree.

If we later build released programs from this public repository, this page will say so and explain how to check one.
