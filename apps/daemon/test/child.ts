// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { restoreData } from "../src/core/migrate/data-schema.js";
import { DATA_SCHEMA_VERSION, FORWARD_MIGRATIONS } from "../src/core/migrate/data-version.js";
import { runMigration, type MigrationStep } from "../src/core/migrate/runner.js";

const [mode, home, arg] = process.argv.slice(2) as [string, string, string | undefined];

if (mode === "migrate") {
  const delay = Number(arg ?? 0);
  const marker = path.join(home, "migrated.txt");
  const step: MigrationStep = {
    id: "mark",
    thing: "a mark",
    verify: () => fs.existsSync(marker),
    run: async () => {
      await new Promise((r) => setTimeout(r, delay));
      fs.writeFileSync(marker, "done");
    },
  };
  const r = await runMigration({ home, steps: [step], retryDelaysMs: [0, 0] });
  process.stdout.write(JSON.stringify({ kind: r.kind }) + "\n");
  process.exit(0);
}

if (mode === "hop") {
  const next = DATA_SCHEMA_VERSION + 1;
  const marker = path.join(home, "hop-next.txt");
  const step: MigrationStep = {
    id: "next",
    thing: "the next version",
    verify: () => fs.existsSync(marker),
    run: () => fs.writeFileSync(marker, String(next)),
  };
  const r = await runMigration({
    home,
    steps: [],
    retryDelaysMs: [0, 0],
    schemaPlan: {
      current: next,
      forward: [...FORWARD_MIGRATIONS, { from: DATA_SCHEMA_VERSION, to: next }],
    },
    hopSteps: { [`${DATA_SCHEMA_VERSION}-${next}`]: [step] },
  });
  process.stdout.write(JSON.stringify({ kind: r.kind, state: r.kind === "ran" && r.state }) + "\n");
  process.exit(0);
}

const r = await restoreData({ home, version: arg });
process.stdout.write(JSON.stringify(r) + "\n");
process.exit(r.code);
