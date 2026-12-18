// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { acquireLock } from "../src/core/lock.js";

const release = acquireLock(process.argv[2]!, "run");
if (!release) process.exit(1);
process.stdout.write("held\n");
setInterval(() => undefined, 60_000);
