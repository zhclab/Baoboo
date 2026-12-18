// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { stripInvisibleKeeping } from "../invisible.js";
import { cutCodepoints } from "../text.js";
import { DELIVERY_LIMITS } from "./limits.js";

const LINE_BREAKS = /[\r\n\t\v\f\u0085\u2028\u2029]/g;
const INVISIBLE = /^[\p{Cc}\p{Cf}]$/u;

export function cleanName(name: string): string {
  const flat = stripInvisibleKeeping(name.replace(LINE_BREAKS, " "), (c) => INVISIBLE.test(c))
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  const cut = cutCodepoints(flat, DELIVERY_LIMITS.name_max_chars);
  return cut.length < flat.length ? `${cut}…` : flat;
}

export function quoteName(name: string): string {
  return `"\u2068${cleanName(name)}\u2069"`;
}

export const WORKING_LINE_TEMPLATE = "{name} is working on it…";

export const THINKING_LINE_TEMPLATE = "{name} is thinking…";
export const REPLYING_LINE_TEMPLATE = "{name} is replying…";

export function workingLine(name: string): string {
  return WORKING_LINE_TEMPLATE.replace("{name}", () => name);
}
