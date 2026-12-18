// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const BindingHostSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
