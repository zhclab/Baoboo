// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { main } from "./cli.js";

process.exitCode = await main(process.argv.slice(2));
