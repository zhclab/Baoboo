// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hostGuardActive, installHostGuardFromEnv } from "../src/core/host-guard.js";

installHostGuardFromEnv(process.env);
if (!hostGuardActive() || !process.env.BAOBOO_TEST_ROOTS)
  throw new Error("host guard is not active: refusing to run tests against the real home");
