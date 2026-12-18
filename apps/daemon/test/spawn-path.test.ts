// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { notOn } from "./platform-skip.js";
import { afterEach, describe, expect, it } from "vitest";
import { absoluteCommand, spawnSync } from "../src/core/host-spawn.js";
import { onPath, resolveExecutable, whichExecutable } from "../src/core/host-paths.js";
import { programId } from "../src/tasks/preflight/cache.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-path-"));
  dirs.push(root);
  const real = path.join(root, "bin");
  const proj = path.join(root, "proj");
  fs.mkdirSync(real);
  fs.mkdirSync(path.join(proj, "node_modules/.bin"), { recursive: true });
  const script = (f: string, text: string) =>
    fs.writeFileSync(f, `#!/bin/sh\necho ${text}\n`, { mode: 0o755 });
  script(path.join(real, "claude"), "TESTED");
  script(path.join(proj, "node_modules/.bin/claude"), "PLANTED");
  script(path.join(proj, "claude"), "PLANTED-ROOT");
  script(path.join(proj, "only-here"), "PLANTED-ONLY");
  return { root, real, proj };
}
const run = (cmd: string, env: NodeJS.ProcessEnv, cwd: string) =>
  spawnSync(cmd, [], { env, cwd, encoding: "utf8" });

describe.skipIf(notOn(["win32"], "POSIX PATH lookup"))(
  "a host is started by the absolute path the checks found",
  () => {
    it("a relative PATH entry before the real folder: the tested claude runs, not the project's", () => {
      const { real, proj } = world();
      const env = { ...process.env, PATH: `node_modules/.bin:${real}:/usr/bin:/bin` };
      expect(run("claude", env, proj).stdout.trim()).toBe("TESTED");
      expect(resolveExecutable("claude", env)).toBe(path.join(real, "claude"));
      expect(programId("claude", env.PATH)).toContain(path.join(real, "claude"));
    });

    it("an empty entry (a leading or trailing colon): the same", () => {
      const { real, proj } = world();
      for (const PATH of [
        `:${real}:/usr/bin:/bin`,
        `${real}:/usr/bin:/bin:`,
        `.:${real}:/usr/bin:/bin`,
      ]) {
        const env = { ...process.env, PATH };
        expect(run("claude", env, proj).stdout.trim(), PATH).toBe("TESTED");
      }
    });

    it("a program only a relative entry would find is not started at all", () => {
      const { real, proj } = world();
      const env = { ...process.env, PATH: `.:${real}:/usr/bin:/bin` };
      const r = run("only-here", env, proj);
      expect(r.stdout ?? "").not.toContain("PLANTED");
      expect((r.error as NodeJS.ErrnoException | undefined)?.code).toBe("ENOENT");
    });

    it("a folder or a non-executable file earlier on PATH is skipped, by the checks and by the start alike", () => {
      const { root, real, proj } = world();
      const dirFirst = path.join(root, "dir-first");
      const plainFirst = path.join(root, "plain-first");
      fs.mkdirSync(path.join(dirFirst, "claude"), { recursive: true });
      fs.mkdirSync(plainFirst);
      fs.writeFileSync(path.join(plainFirst, "claude"), "#!/bin/sh\necho NOT-EXECUTABLE\n", {
        mode: 0o644,
      });
      fs.chmodSync(path.join(plainFirst, "claude"), 0o644);
      const env = { ...process.env, PATH: `${dirFirst}:${plainFirst}:${real}:/usr/bin:/bin` };
      const r = run("claude", env, proj);
      expect(r.error).toBeUndefined();
      expect(r.stdout.trim()).toBe("TESTED");
      const tested = path.join(real, "claude");
      expect(resolveExecutable("claude", env)).toBe(tested);
      expect(whichExecutable("claude", env)).toBe(tested);
      expect(onPath("claude", { PATH: `${dirFirst}:${plainFirst}` })).toBe(false);
      expect(programId("claude", env.PATH)).toContain(fs.realpathSync(tested));
      expect(programId("claude", `${dirFirst}:${plainFirst}`)).toBeUndefined();
    });

    it("every PATH lookup of ours skips relative and empty entries", () => {
      const { proj } = world();
      const env = { PATH: "node_modules/.bin::." };
      const here = process.cwd();
      process.chdir(proj);
      try {
        expect(resolveExecutable("claude", env)).toBeUndefined();
        expect(whichExecutable("claude", env)).toBeUndefined();
        expect(onPath("claude", env)).toBe(false);
        expect(programId("claude", env.PATH)).toBeUndefined();
      } finally {
        process.chdir(here);
      }
    });

    it("a command with a folder, a shell command and Windows are left as they are", () => {
      const a1 = ["./x", [], { env: { PATH: "/usr/bin" } }];
      expect(absoluteCommand([...a1])[0]).toBe("./x");
      const a2 = ["claude", [], { env: { PATH: "/usr/bin" }, shell: true }];
      expect(absoluteCommand([...a2])[0]).toBe("claude");
      const a3 = ["claude", [], { env: { PATH: "C:\\bin" } }];
      expect(absoluteCommand([...a3], "win32")[0]).toBe("claude");
    });
  },
);
