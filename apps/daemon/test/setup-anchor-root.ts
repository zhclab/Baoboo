// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostContext } from "../src/core/host-paths.js";
import * as anchors from "../src/session-bind/roster-anchor.js";

const relocate = (anchors as { relocateAnchorRootForTests?: (d: string | undefined) => void })
  .relocateAnchorRootForTests;
if (!relocate)
  throw new Error(
    "roster-anchor.ts has no relocateAnchorRootForTests: refusing to run against the real state folder",
  );
relocate(hostContext().env.BAOBOO_TEST_STATE_DIR);
