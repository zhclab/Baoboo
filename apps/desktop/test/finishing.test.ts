// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { viewOf } from "../sidecar/background.js";
import { finishingOf } from "../sidecar/control.js";

describe("finishing reaches the app", () => {
  it("an AI that is finishing keeps its state and says what it is finishing for", () => {
    expect(viewOf({ actual: "online", finishing: "restart" } as never)).toEqual({
      state: "online",
      finishing: "restart",
    });
    expect(viewOf({ actual: "online" } as never)).toEqual({ state: "online" });
  });
  it("the whole status says pause when any AI is being paused, restart for the rest, nothing when none finishes", () => {
    expect(finishingOf([{}, {}])).toBeUndefined();
    expect(finishingOf([{ finishing: "restart" }, {}])).toBe("restart");
    expect(finishingOf([{ finishing: "stop" }])).toBeUndefined();
    expect(finishingOf([{ finishing: "remove" }, {}])).toBeUndefined();
    expect(finishingOf([{ finishing: "remove" }, { finishing: "restart" }])).toBe("restart");
    expect(finishingOf([{ finishing: "restart" }, { finishing: "pause" }])).toBe("pause");
  });
});
