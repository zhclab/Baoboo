// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash } from "node:crypto";
import path from "node:path";

export const policyPath = "tools/boundary/non-public.json";
export const digest = (s) => createHash("sha256").update(s, "utf16le").digest("hex");
const factor = 31;
const step = (value, code) => (Math.imul(value, factor) + code) >>> 0;
const fingerprint = (s) => {
  let quick = 0;
  for (let i = 0; i < s.length; i++) quick = step(quick, s.charCodeAt(i));
  return { length: s.length, quick, sha256: digest(s) };
};
const at = (root, f) => path.relative(root, path.resolve(root, f)).split(path.sep).join("/");

export function publicPolicy(cfg) {
  const policies = {
    version: 1,
    modules: cfg.files.map((f) => {
      const portable = f.split(path.sep).join("/");
      const stub = path.posix.basename(portable);
      const tail = portable.split("/").slice(-2).join("/");
      return {
        path: digest(portable),
        stem: fingerprint(stub.replace(/\.ts$/, "")),
        stub: digest(stub),
        text: [fingerprint(`/${tail}\n`), fingerprint(`// ${tail}\n`)],
      };
    }),
    importers: cfg.importers.map(digest),
    texts: cfg.strings.map(fingerprint),
    lists: cfg.capabilities.map((c) => ({
      name: digest(c.array),
      values: c.never.map((value) => fingerprint(JSON.stringify(value))),
    })),
  };
  return validatedPolicy(policies);
}

const isDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isFingerprint = (f) =>
  f &&
  Number.isSafeInteger(f.length) &&
  f.length > 0 &&
  Number.isSafeInteger(f.quick) &&
  f.quick >= 0 &&
  f.quick <= 0xffffffff &&
  isDigest(f.sha256);
const nonempty = (a, test) => Array.isArray(a) && a.length > 0 && a.every(test);

export function validatedPolicy(cfg) {
  if (
    cfg?.version !== 1 ||
    !nonempty(
      cfg.modules,
      (m) =>
        m &&
        isDigest(m.path) &&
        isDigest(m.stub) &&
        isFingerprint(m.stem) &&
        m.text?.length === 2 &&
        nonempty(m.text, isFingerprint),
    ) ||
    !nonempty(cfg.importers, isDigest) ||
    !nonempty(cfg.texts, isFingerprint) ||
    !nonempty(cfg.lists, (l) => l && isDigest(l.name) && nonempty(l.values, isFingerprint))
  )
    throw new Error("Invalid public boundary policy");
  return cfg;
}

function present(s, fingerprints) {
  const groups = new Map();
  const found = new Set();
  for (const f of fingerprints) {
    if (!groups.has(f.length)) groups.set(f.length, new Map());
    const quick = groups.get(f.length);
    if (!quick.has(f.quick)) quick.set(f.quick, new Set());
    quick.get(f.quick).add(f.sha256);
  }
  for (const [length, quick] of groups) {
    if (s.length < length) continue;
    let value = 0,
      power = 1;
    for (let i = 0; i < length; i++) {
      value = step(value, s.charCodeAt(i));
      power = Math.imul(power, factor);
    }
    for (let start = 0; ; start++) {
      const candidates = quick.get(value);
      if (candidates) {
        const h = digest(s.slice(start, start + length));
        if (candidates.has(h)) found.add(h);
      }
      if (start + length === s.length) break;
      value =
        (step(value, s.charCodeAt(start + length)) - Math.imul(power, s.charCodeAt(start))) >>> 0;
    }
  }
  return found;
}

export const pathDigest = (root, f) => digest(at(root, f));

export function seesPrivateImport(source, modules) {
  for (const [, form, specifier, close] of source.matchAll(
    /(from\s+|import\()["']([^"']*)(?=(["']|$))/g,
  )) {
    for (
      let slash = specifier.indexOf("/");
      slash >= 0;
      slash = specifier.indexOf("/", slash + 1)
    ) {
      const suffix = specifier.slice(slash + 1);
      if (
        modules.some(({ stem }) => {
          const literal = suffix.slice(0, stem.length);
          const rest = suffix.slice(stem.length);
          return (
            literal.length === stem.length &&
            (form === "import(" || (close && /^(?:\.js|\.ts)?$/.test(rest))) &&
            digest(literal) === stem.sha256
          );
        })
      )
        return true;
    }
  }
  return false;
}

export function publicBundleFindings(root, text, inputs, raw) {
  const cfg = validatedPolicy(raw);
  const found = [];
  const inputIds = new Set(inputs.map((i) => pathDigest(root, i)));
  const textHits = present(text, [...cfg.modules.flatMap((m) => m.text), ...cfg.texts]);
  for (const m of cfg.modules) {
    if (inputIds.has(m.path)) found.push("the bundle contains a restricted input file");
    if (m.text.some((f) => textHits.has(f.sha256)))
      found.push("the bundle contains a restricted module reference");
  }
  for (const f of cfg.texts)
    if (textHits.has(f.sha256)) found.push("the bundle contains a restricted literal");

  const lists = new Map();
  for (const match of text.matchAll(/\b(\w+)\s*=\s*\[/g)) {
    const start = match.index + match[0].length;
    const end = text.indexOf("]", start);
    const id = digest(match[1]);
    if (end >= 0 && !lists.has(id)) lists.set(id, text.slice(start, end));
  }
  for (const list of cfg.lists) {
    const content = lists.get(list.name);
    if (content === undefined) found.push("the bundle is missing a required capability list");
    else {
      const hits = present(content, list.values);
      for (const f of list.values)
        if (hits.has(f.sha256)) found.push("the bundle claims a disabled capability");
    }
  }
  return found;
}
