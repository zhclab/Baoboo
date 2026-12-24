// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = fs.readFileSync(path.join(here, "../install-macos.sh"), "utf8");
const CLI = fs.readFileSync(path.join(here, "../../../apps/daemon/src/cli.ts"), "utf8");

describe("the app's setup takes what the installer passes", () => {
  it("the installer passes the token as BAOBOO_PAIR_TOKEN to `setup --token-from-env`, never as an argument", () => {
    expect(SCRIPT).toContain(
      '(BAOBOO_PAIR_TOKEN="$PAIR_TOKEN"; export BAOBOO_PAIR_TOKEN; app_program setup --token-from-env <"$IN")',
    );
    expect(SCRIPT).toContain(
      '(BAOBOO_PAIR_TOKEN="$PAIR_TOKEN"; export BAOBOO_PAIR_TOKEN; app_program setup --agent --token-from-env </dev/null)',
    );
    expect(SCRIPT).not.toMatch(/setup --token "\$PAIR_TOKEN"/);
  });
  it("the app's `setup` command accepts --token-from-env and takes the token out of its environment first", () => {
    const at = CLI.indexOf('case "setup": {');
    expect(at).toBeGreaterThan(0);
    const options = CLI.slice(at, CLI.indexOf("});", at));
    expect(options).toMatch(/"token-from-env": \{ type: "boolean"/);
    const main = CLI.slice(CLI.indexOf("export async function main("));
    expect(main.indexOf("takePairToken(process.env)")).toBeLessThan(
      main.indexOf("initHostContext()"),
    );
  });
});
