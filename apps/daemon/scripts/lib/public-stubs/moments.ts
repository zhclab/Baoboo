// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { P1McpToolName } from "@baoboo/protocol";
import { localError } from "../../../src/api/errors.js";

export interface P1ToolSet {
  owns(name: string): boolean;
  listed(): Promise<P1McpToolName[]>;
  call(name: string, input: unknown): Promise<Record<string, unknown>>;
}

export class MomentTools implements P1ToolSet {
  constructor(...ignored: unknown[]) {
    void ignored;
  }
  owns(name: string): boolean {
    void name;
    return false;
  }
  async listed(): Promise<P1McpToolName[]> {
    return [];
  }
  async call(name: string, input: unknown): Promise<Record<string, unknown>> {
    void input;
    throw localError("not_found", `unknown tool ${name}`);
  }
}
