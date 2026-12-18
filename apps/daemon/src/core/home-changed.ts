// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export class HomeChangedError extends Error {
  constructor() {
    super("The data folder changed during removal.");
    this.name = "HomeChangedError";
  }
}
