// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const FIELDS = {
  approve: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["nonce", true],
    key_dir: ["string", true],
    prev: ["prev", true],
    next_doc: ["string", true],
    hints: ["hints", true],
    timeout_s: ["timeout", true],
  },
  roster: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["nonce", true],
    key_dir: ["string", true],
    doc: ["string", true],
    timeout_s: ["timeout", true],
  },
  describe: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    prev_doc: ["string", false],
    next_doc: ["string", true],
    hints: ["hints", false],
  },
  describe_roster: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    doc: ["string", true],
  },
  public_key: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    key_dir: ["string", true],
  },
  check: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    line: ["string", true],
    decision: ["decision", false],
  },
  repin: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["nonce", true],
    key_dir: ["string", true],
    doc: ["string", true],
    timeout_s: ["timeout", true],
  },
  describe_repin: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    doc: ["string", true],
    key_dir: ["string", false],
  },
  team: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["nonce", true],
    members: ["members", true],
    hints: ["team_hints", true],
    timeout_s: ["timeout", true],
  },
  describe_team: {
    v: ["version", true],
    op: ["op", true],
    nonce: ["string", false],
    members: ["describe_members", true],
    hints: ["team_hints", false],
  },
};

const SIG = { key_id: "k1", alg: "ed25519", sig: "c2ln" };
const PREV = { doc: "{}", sig: SIG };
const HINTS_FULL = {
  ai_name: "Pip",
  owner_name: "Zoe",
  owner_baoboo_id: "11112222",
  kinds: { a: "ai", b: "own_ai" },
  chats: { c: "Team room" },
  lookalike: ["a"],
};
const MEMBER = { key_dir: "/nonexistent/baoboo-vectors", prev: null, next_doc: "{}" };
const baseValue = (op, field, kind) =>
  ({
    version: 2,
    op,
    nonce: "n1",
    string: field === "key_dir" ? "/nonexistent/baoboo-vectors" : "x",
    timeout: 5,
    prev: null,
    hints: {},
    decision: "allow",
    members: [MEMBER],
    describe_members: [{ next_doc: "x" }],
    team_hints: {},
  })[kind];

const VARIANTS = {
  version: [
    ["1", 1, false],
    ["3", 3, false],
    ['"2"', "2", false],
    ["2.5", 2.5, false],
  ],
  op: [],
  decision: [
    ["not_now", "not_now", true],
    ["timeout", "timeout", true],
    ["allow_key_replaced", "allow_key_replaced", true],
    ["allow_second_key_replaced", "allow_second_key_replaced", true],
    ["caller_other_team", "caller_other_team", true],
    ["caller_same_team", "caller_same_team", true],
    ["caller_eval", "caller_eval", true],
    ["caller_node_env", "caller_node_env", true],
    ["caller_other_script", "caller_other_script", true],
    ["caller_measure", "caller_measure", true],
    ["allow_early", "allow_early", true],
    ["Allow", "Allow", false],
    ["a number", 1, false],
  ],
  nonce: [
    ["empty", "", false],
    ["a number", 1, false],
    ["long", "n".repeat(64), true],
  ],
  string: [
    ["empty", "", true],
    ["a number", 1, false],
    ["true", true, false],
    ["an array", [], false],
    ["an object", {}, false],
    ["unicode", "Zoë 😀  x", true],
  ],
  timeout: [
    ["1", 1, true],
    ["600", 600, true],
    ["0", 0, false],
    ["601", 601, false],
    ["-1", -1, false],
    ["5.5", 5.5, false],
    ['"5"', "5", false],
  ],
  prev: [
    ["a signed document", PREV, true],
    ["a string", "x", false],
    ["an array", [], false],
    ["no sig", { doc: "{}" }, false],
    ["no doc", { sig: SIG }, false],
    ["sig null", { doc: "{}", sig: null }, false],
    ["doc null", { doc: null, sig: SIG }, false],
    ["doc a number", { doc: 1, sig: SIG }, false],
    ["an extra field", { ...PREV, more: "x" }, false],
    ["sig with an extra field", { doc: "{}", sig: { ...SIG, more: "x" } }, false],
    ["sig without alg", { doc: "{}", sig: { key_id: "k1", sig: "c2ln" } }, false],
    ["sig.alg null", { doc: "{}", sig: { ...SIG, alg: null } }, false],
    ["sig.sig a number", { doc: "{}", sig: { ...SIG, sig: 1 } }, false],
  ],
  members: [
    ["two members", [MEMBER, { ...MEMBER, prev: PREV }], true],
    ["eight members", Array(8).fill(MEMBER), true],
    ["nine members", Array(9).fill(MEMBER), false],
    ["empty", [], false],
    ["an object", MEMBER, false],
    ["a member without prev", [{ key_dir: "x", next_doc: "{}" }], false],
    [
      "a member with prev absent but an extra field",
      [{ key_dir: "x", next_doc: "{}", more: null }],
      false,
    ],
    ["a member with an extra field", [{ ...MEMBER, more: "x" }], false],
    ["a member without key_dir", [{ prev: null, next_doc: "{}" }], false],
    ["a member whose next_doc is null", [{ ...MEMBER, next_doc: null }], false],
    ["a member whose key_dir is a number", [{ ...MEMBER, key_dir: 1 }], false],
    ["a member whose prev has no sig", [{ ...MEMBER, prev: { doc: "{}" } }], false],
    [
      "a member whose prev has an extra field",
      [{ ...MEMBER, prev: { ...PREV, more: "x" } }],
      false,
    ],
    ["a null member", [null], false],
    ["a string member", ["x"], false],
  ],
  describe_members: [
    ["with prev_doc", [{ prev_doc: "x", next_doc: "y" }], true],
    ["eight", Array(8).fill({ next_doc: "x" }), true],
    ["nine", Array(9).fill({ next_doc: "x" }), false],
    ["empty", [], false],
    ["without next_doc", [{ prev_doc: "x" }], false],
    ["prev_doc null", [{ prev_doc: null, next_doc: "x" }], false],
    ["an extra field", [{ next_doc: "x", key_dir: "y" }], false],
    ["a null member", [null], false],
  ],
  team_hints: [
    ["both hints", { ai_names: { a: "Lead" }, ai_baoboo_ids: { a: "11112222" } }, true],
    ["empty maps", { ai_names: {}, ai_baoboo_ids: {} }, true],
    ["a name that is a number", { ai_names: { a: 1 } }, false],
    ["a name that is null", { ai_names: { a: null } }, false],
    ["ai_names null", { ai_names: null }, false],
    ["ai_names an array", { ai_names: ["x"] }, false],
    ["a grant hint", { ai_name: "Pip" }, false],
    ["an unknown hint", { flag: "x" }, false],
    ["an array", [], false],
    ["a string", "x", false],
  ],
  hints: [
    ["every hint", HINTS_FULL, true],
    ["ai_name null", { ai_name: null }, false],
    ["owner_name null", { owner_name: null }, false],
    ["owner_baoboo_id null", { owner_baoboo_id: null }, false],
    ["ai_name a number", { ai_name: 1 }, false],
    ["kinds empty", { kinds: {} }, true],
    ["kinds person", { kinds: { a: "person" } }, false],
    ["kinds null value", { kinds: { a: null } }, false],
    ["kinds null", { kinds: null }, false],
    ["kinds an array", { kinds: ["ai"] }, false],
    ["chats a number value", { chats: { c: 1 } }, false],
    ["chats null value", { chats: { c: null } }, false],
    ["chats null", { chats: null }, false],
    ["lookalike empty", { lookalike: [] }, true],
    ["lookalike a null item", { lookalike: [null] }, false],
    ["lookalike a string", { lookalike: "a" }, false],
    ["lookalike null", { lookalike: null }, false],
    ["an unknown hint", { flag: "x" }, false],
    ["an array", [], false],
    ["a string", "x", false],
  ],
};

export function buildVectors() {
  const requests = [];
  const add = (name, line, accept) => requests.push({ name, line, accept });
  for (const [op, fields] of Object.entries(FIELDS)) {
    const base = {};
    for (const [f, [kind]] of Object.entries(fields)) base[f] = baseValue(op, f, kind);
    add(`${op}: every field, base values`, JSON.stringify(base), true);
    const req = Object.fromEntries(Object.entries(base).filter(([f]) => fields[f][1]));
    if (Object.keys(req).length !== Object.keys(base).length)
      add(`${op}: only the required fields`, JSON.stringify(req), true);
    for (const [f, [kind, required]] of Object.entries(fields)) {
      const without = { ...base };
      delete without[f];
      add(`${op}: ${f} absent`, JSON.stringify(without), !required);
      add(`${op}: ${f} null`, JSON.stringify({ ...base, [f]: null }), kind === "prev");
      for (const [label, value, ok] of VARIANTS[kind])
        add(`${op}: ${f} ${label}`, JSON.stringify({ ...base, [f]: value }), ok);
    }
    add(`${op}: an unknown field`, JSON.stringify({ ...base, extra: "x" }), false);
    add(`${op}: an unknown field that is null`, JSON.stringify({ ...base, extra: null }), false);
    add(
      `${op}: another op's value`,
      JSON.stringify({ ...base, op: op === "approve" ? "roster" : "approve" }),
      false,
    );
  }
  add("no op", JSON.stringify({ v: 2, nonce: "n1" }), false);
  add("an unknown op", JSON.stringify({ v: 2, op: "sign", nonce: "n1" }), false);
  add("op null", JSON.stringify({ v: 2, op: null, nonce: "n1" }), false);
  for (const [name, line] of [
    ["not JSON", "not json"],
    ["empty", ""],
    ["null", "null"],
    ["an array", "[]"],
    ["a string", '"x"'],
    ["a number", "2"],
  ])
    add(`a line that is ${name}`, line, false);
  add(
    "daemon: a first grant (prev null)",
    '{"v":2,"op":"approve","nonce":"0123456789abcdef0123456789abcdef","key_dir":"/nonexistent/baoboo-vectors","prev":null,"next_doc":"{}","hints":{"ai_name":"Pip","owner_name":"Zoe","owner_baoboo_id":"11112222"},"timeout_s":600}',
    true,
  );
  add(
    "daemon: a later grant (prev signed)",
    '{"v":2,"op":"approve","nonce":"0123456789abcdef0123456789abcdef","key_dir":"/nonexistent/baoboo-vectors","prev":{"doc":"{}","sig":{"key_id":"k1","alg":"ed25519","sig":"c2ln"}},"next_doc":"{}","hints":{},"timeout_s":600}',
    true,
  );
  add(
    "daemon: a roster prompt",
    '{"v":2,"op":"roster","nonce":"0123456789abcdef0123456789abcdef","key_dir":"/nonexistent/baoboo-vectors","doc":"{}","timeout_s":600}',
    true,
  );
  add(
    "daemon: a key repair (baoboo allow --repair-key)",
    '{"v":2,"op":"repin","nonce":"0123456789abcdef0123456789abcdef","key_dir":"/nonexistent/baoboo-vectors","doc":"{}","timeout_s":600}',
    true,
  );
  add(
    "daemon: the team window",
    '{"v":2,"op":"team","nonce":"0123456789abcdef0123456789abcdef","members":[{"key_dir":"/nonexistent/baoboo-vectors","prev":null,"next_doc":"{}"},{"key_dir":"/nonexistent/baoboo-vectors-2","prev":{"doc":"{}","sig":{"key_id":"k1","alg":"ed25519","sig":"c2ln"}},"next_doc":"{}"}],"hints":{},"timeout_s":600}',
    true,
  );
  add(
    "whitespace between tokens",
    '{ "v" : 2 , "op" : "public_key" , "key_dir" : "/nonexistent/baoboo-vectors" }',
    true,
  );
  add(
    "a lone surrogate in a hint",
    '{"v":2,"op":"describe","next_doc":"x","hints":{"ai_name":"\\ud800"}}',
    false,
  );

  const PK = '"op":"public_key","key_dir":"x"';
  for (const [name, line, accept] of [
    ["duplicate v, the last one valid", `{"v":3,${PK},"v":2}`, false],
    ["duplicate v, the first one valid", `{"v":2,${PK},"v":3}`, false],
    ["duplicate v, the same value", `{"v":2,"v":2,${PK}}`, false],
    [
      "duplicate op",
      '{"v":2,"op":"describe_roster","doc":"x","op":"public_key","key_dir":"x"}',
      false,
    ],
    [
      "duplicate key inside hints",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"ai_name":"a","ai_name":"b"}}',
      false,
    ],
    [
      "duplicate key inside prev.sig",
      '{"v":2,"op":"approve","nonce":"n1","key_dir":"x","prev":{"doc":"{}","sig":{"key_id":"k","alg":"ed25519","sig":"s","sig":"t"}},"next_doc":"x","hints":{},"timeout_s":5}',
      false,
    ],
    [
      "two chats keys that differ only in normalisation",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"\u00e9":"a","e\u0301":"b"}}}',
      false,
    ],
    [
      "kinds: a bogus value under é, then e + accent",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"kinds":{"\u00e9":"bogus","e\u0301":"ai"}}}',
      false,
    ],
    [
      "kinds: e + accent, then é",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"kinds":{"e\u0301":"ai","\u00e9":"own_ai"}}}',
      false,
    ],
    [
      "chats: K and the Kelvin sign",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"K":"a","\u212a":"b"}}}',
      false,
    ],
    [
      "chats: Å and the Angstrom sign",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"\u00c5":"a","\u212b":"b"}}}',
      false,
    ],
    [
      "chats: a Hangul syllable and its letters",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"\uac00":"a","\u1100\u1161":"b"}}}',
      false,
    ],
    [
      "chats: two accents in either order",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"a\u0323\u0301":"a","a\u0301\u0323":"b"}}}',
      false,
    ],
    [
      "chats: K and k (no case folding)",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"K":"a","k":"b"}}}',
      true,
    ],
    [
      "chats: fi and the fi ligature (only compatibility-equal)",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"fi":"a","\ufb01":"b"}}}',
      true,
    ],
    [
      "a single Kelvin-sign key",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"chats":{"\u212a":"a"}}}',
      true,
    ],
    [
      "an envelope key written as a canonical equivalent",
      '{"v":2,"op":"public_key","key_dir":"x","k\u0065y_dir":"y"}',
      false,
    ],
    ["a leading byte order mark", `\ufeff{"v":2,${PK}}`, false],
    ["a byte order mark after the value", `{"v":2,${PK}}\ufeff`, false],
    ["a byte order mark between tokens", `{"v":2,\ufeff${PK}}`, false],
    ["a byte order mark inside a string", '{"v":2,"op":"public_key","key_dir":"\ufeffx"}', true],
    ["v 2.0", `{"v":2.0,${PK}}`, false],
    ["v 2.00000000000000000001", `{"v":2.00000000000000000001,${PK}}`, false],
    ["v 2e0", `{"v":2e0,${PK}}`, false],
    ["v 2E0", `{"v":2E0,${PK}}`, false],
    ["v 20e-1", `{"v":20e-1,${PK}}`, false],
    ["v 02", `{"v":02,${PK}}`, false],
    ["v -2", `{"v":-2,${PK}}`, false],
    ["v +2", `{"v":+2,${PK}}`, false],
    ["v -0", `{"v":-0,${PK}}`, false],
    [
      "timeout_s 5.0",
      '{"v":2,"op":"roster","nonce":"n1","key_dir":"x","doc":"x","timeout_s":5.0}',
      false,
    ],
    [
      "timeout_s 1e2",
      '{"v":2,"op":"roster","nonce":"n1","key_dir":"x","doc":"x","timeout_s":1e2}',
      false,
    ],
    [
      "timeout_s 0005",
      '{"v":2,"op":"roster","nonce":"n1","key_dir":"x","doc":"x","timeout_s":0005}',
      false,
    ],
    [
      "an integer above 2^53-1 in an unknown place",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"kinds":{"a":9007199254740993}}}',
      false,
    ],
    ["tabs between tokens", `{\t"v"\t:\t2\t,${PK}}`, true],
    ["spaces before and after", `  {"v":2,${PK}}  `, true],
    ["a carriage return between tokens", `{"v":2,\r${PK}}`, false],
    ["a form feed between tokens", `{"v":2,\f${PK}}`, false],
    ["a no-break space between tokens", `{"v":2,\u00a0${PK}}`, false],
    ["a trailing comma", `{"v":2,${PK},}`, false],
    ["text after the value", `{"v":2,${PK}}x`, false],
    ["two values", `{"v":2,${PK}}{}`, false],
    ["True", `{"v":2,${PK},"x":True}`, false],
    ["single quotes", "{'v':2,'op':'public_key','key_dir':'x'}", false],
    [
      "the escapes JSON allows",
      '{"v":2,"op":"public_key","key_dir":"\\"\\\\\\/\\b\\f\\n\\r\\t\\u0041"}',
      true,
    ],
    ["a surrogate pair escape", '{"v":2,"op":"public_key","key_dir":"\\ud83d\\ude00"}', true],
    ["a raw emoji", '{"v":2,"op":"public_key","key_dir":"\u{1F600}"}', true],
    ["a lone low surrogate escape", '{"v":2,"op":"public_key","key_dir":"\\ude00"}', false],
    [
      "a high surrogate escape followed by text",
      '{"v":2,"op":"public_key","key_dir":"\\ud83dx"}',
      false,
    ],
    ["an unknown escape", '{"v":2,"op":"public_key","key_dir":"\\x41"}', false],
    ["a short unicode escape", '{"v":2,"op":"public_key","key_dir":"\\u00"}', false],
    ["a raw tab inside a string", '{"v":2,"op":"public_key","key_dir":"a\tb"}', false],
    ["an escaped NUL", '{"v":2,"op":"public_key","key_dir":"a\\u0000b"}', true],
    ["an unterminated string", '{"v":2,"op":"public_key","key_dir":"x}', false],
    [
      "nesting 64 deep",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"lookalike":' +
        "[".repeat(62) +
        "]".repeat(62) +
        "}}",
      false,
    ],
    [
      "nesting 65 deep",
      '{"v":2,"op":"describe","next_doc":"x","hints":{"lookalike":' +
        "[".repeat(63) +
        "]".repeat(63) +
        "}}",
      false,
    ],
  ])
    add(`reader: ${name}`, line, accept);

  const sigOk = { key_id: "k1", alg: "ed25519", sig: "c2ln" };
  const allow = { nonce: "n1", decision: "allow", doc: "{}", dwell_ms: 1200, sig: sigOk };
  const answers = [];
  const ans = (name, stdout, accept) => answers.push({ name, stdout, accept });
  ans(
    "allow, as the helper writes it (sorted keys)",
    '{"decision":"allow","doc":"{}","dwell_ms":1200,"nonce":"n1","sig":{"alg":"ed25519","key_id":"k1","sig":"c2ln"}}\n',
    true,
  );
  ans("allow without dwell_ms", JSON.stringify({ ...allow, dwell_ms: undefined }) + "\n", true);
  ans("deny", '{"decision":"deny","nonce":"n1"}\n', false);
  ans(
    "deny with an empty nonce (a request it could not read)",
    '{"decision":"deny","nonce":""}\n',
    false,
  );
  ans("allow, another nonce", JSON.stringify({ ...allow, nonce: "n2" }) + "\n", false);
  ans("allow, no sig", JSON.stringify({ ...allow, sig: undefined }) + "\n", false);
  ans("allow, sig null", JSON.stringify({ ...allow, sig: null }) + "\n", false);
  ans(
    "allow, alg p256",
    JSON.stringify({ ...allow, sig: { ...sigOk, alg: "p256" } }) + "\n",
    false,
  );
  ans("allow, an extra field", JSON.stringify({ ...allow, more: 1 }) + "\n", false);
  ans(
    "allow, sig with an extra field",
    JSON.stringify({ ...allow, sig: { ...sigOk, more: 1 } }) + "\n",
    false,
  );
  ans("allow, doc null", JSON.stringify({ ...allow, doc: null }) + "\n", false);
  ans("allow, dwell_ms null", JSON.stringify({ ...allow, dwell_ms: null }) + "\n", false);
  ans("allow, dwell_ms negative", JSON.stringify({ ...allow, dwell_ms: -1 }) + "\n", false);
  ans("allow, decision Allow", JSON.stringify({ ...allow, decision: "Allow" }) + "\n", false);
  ans("two allow lines", JSON.stringify(allow) + "\n" + JSON.stringify(allow) + "\n", false);
  ans("nothing", "", false);
  ans("not JSON", "allow\n", false);
  return {
    _note:
      "Shared vectors of the daemon <-> approval helper protocol. Written by gen-helper-protocol-vectors.mjs; do not edit by hand. " +
      "`requests[].accept`: the helper accepts this exact line (the envelope; documents are checked afterwards). " +
      '`answers[].accept`: parseApprovalResponse(stdout, "n1") is an allow.',
    fields: FIELDS,
    requests,
    answers,
  };
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const VECTORS_FILE = path.join(here, "helper-protocol-vectors.json");
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  fs.writeFileSync(
    VECTORS_FILE,
    JSON.stringify(buildVectors(), null, 2).replace(
      /[\u0080-\uffff]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ) + "\n",
  );
