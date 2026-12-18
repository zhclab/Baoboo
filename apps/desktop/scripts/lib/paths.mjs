// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DIST = path.join(DESKTOP_DIR, "dist");
export const TAURI_DIR = path.join(DESKTOP_DIR, "src-tauri");
export const WEB_DIR = path.resolve(DESKTOP_DIR, "../web");

export const bundleDir = (universal = false) =>
  path.join(TAURI_DIR, "target", universal ? "universal-apple-darwin" : "", "release/bundle");
