// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export interface SpecExample {
  section: string;
  index: number;
  line: number;
  raw: string;
  value?: unknown;
  parseError?: string;
}

const HEADING_RE = /^#{2,3} (\d+(?:\.\d+)?)\.?\s/;

export function extractJsonExamples(markdown: string): SpecExample[] {
  const lines = markdown.split("\n");
  const out: SpecExample[] = [];
  const counters = new Map<string, number>();
  let section = "0";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const h = line.match(HEADING_RE);
    if (h) {
      section = h[1] as string;
      continue;
    }
    if (!/^```json\s*$/.test(line)) continue;
    const start = i;
    const body: string[] = [];
    i++;
    while (i < lines.length && !/^```\s*$/.test(lines[i] as string)) {
      body.push(lines[i] as string);
      i++;
    }
    const index = counters.get(section) ?? 0;
    counters.set(section, index + 1);
    const raw = body.join("\n");
    const example: SpecExample = { section, index, line: start + 1, raw };
    try {
      example.value = JSON.parse(raw);
    } catch (e) {
      example.parseError = (e as Error).message;
    }
    out.push(example);
  }
  return out;
}
