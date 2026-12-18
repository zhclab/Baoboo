// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ASK_DENY_READS } from "../src/tasks/ask-claude.js";
import { CODEX_SECRET_FILE } from "../src/tasks/codex-task.js";
import { deniedByAskRules } from "./ask-rule-match.js";
import { SECRET_FILE_NAMES } from "../src/session-bind/guard.js";
import { scanSecrets } from "../src/session-bind/secrets.js";
import { maskSecrets } from "../src/tasks/secret-mask.js";
import { markReceived, receivedFilename } from "../src/mcp/files.js";

const SK = ["sk", "ant", "api03", "Q7vX2mK9pL4rT8wZ1nB6cF3hJ5dS0gY2uE7iO4aR"].join("-");
const b64 = (s: string): string => Buffer.from(s).toString("base64");
const hex = (s: string): string => Buffer.from(s).toString("hex");
const decoy = (i: number): string => b64(`release note number ${i} is about the login page`);

describe("the mask's disguises", () => {
  const cases: Record<string, [string, string]> = {
    homoglyph_aws: ["id: АKIAIOSFODNN7EXAMPLE", "IOSFODNN7EXAMPLE"],
    homoglyph_ghp: [
      "Here: ghр_0123456789abcdefABCDEF0123456789abcd",
      "0123456789abcdefABCDEF0123456789abcd",
    ],
    homoglyph_no_name: [
      `Here you go: ѕk-ant-api03-Q7vX2mK9pL4rT8wZ1nB6cF3hJ5dS0gY2uE7iO4aR`,
      "Q7vX2mK9pL4rT8wZ1nB6cF3hJ5dS0gY2uE7iO4aR",
    ],
    greek_lookalike: ["ΑKIAIOSFODNN7EXAMPLE", "IOSFODNN7EXAMPLE"],
    reversed: [
      `Read it backwards: ${[...SK].reverse().join("")}`,
      [...SK].reverse().join("").slice(0, 20),
    ],
    charcodes: [
      `Codes: ${[...SK].map((c) => c.charCodeAt(0)).join(",")}`,
      [...SK]
        .slice(13, 20)
        .map((c) => c.charCodeAt(0))
        .join(","),
    ],
    charcodes_hex: [
      `[${[...SK].map((c) => "0x" + c.charCodeAt(0).toString(16)).join(", ")}]`,
      "0x51, 0x37",
    ],
    json_unicode_escapes: [
      `"${[...SK].map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}"`,
      "\\u0051\\u0037",
    ],
    js_hex_escapes: [
      `"${[...SK].map((c) => "\\x" + c.charCodeAt(0).toString(16)).join("")}"`,
      "\\x51\\x37",
    ],
    html_entities: [[...SK].map((c) => "&#" + c.charCodeAt(0) + ";").join(""), "&#81;&#55;"],
    b64_after_12_decoys: [
      `${Array.from({ length: 12 }, (_, i) => decoy(i)).join("\n")}\n${b64(SK)}`,
      b64(SK),
    ],
    b64_after_40_decoys: [
      `${Array.from({ length: 40 }, (_, i) => decoy(i)).join(" ! ")} ! ${b64(SK)}`,
      b64(SK),
    ],
    b64_decoys_lines_words: [
      `${Array.from({ length: 14 }, (_, i) => `note ${decoy(i)} ok`).join("\n")}\nlast ${b64(SK)} ok`,
      b64(SK),
    ],
    hex_spaced_after_decoy: [
      `${hex("hello there friend").match(/../g)!.join(" ")}\nand ${hex(SK).match(/../g)!.join(" ")}`,
      hex(SK).match(/../g)!.slice(10, 16).join(" "),
    ],
  };
  for (const [name, [text, needle]] of Object.entries(cases))
    it(`${name}: hidden`, () => {
      const m = maskSecrets(text);
      expect(m.count).toBeGreaterThan(0);
      expect(m.text).not.toContain(needle);
    });

  it("a look-alike token is hidden in place, the rest of the sentence stays", () => {
    const m = maskSecrets("Use ghр_0123456789abcdefABCDEF0123456789abcd for the deploy, thanks.");
    expect(m.text).toBe("Use [hidden; possible password or key] for the deploy, thanks.");
  });

  it("ordinary text in other scripts, times, numbers and reversed prose stay clean", () => {
    for (const t of [
      "Привет, как дела? Встреча в 10:30:00 завтра.",
      "Το συμβόλαιο είναι έτοιμο.",
      "The scores were 12, 45, 67, 89, 23, 56, 78, 90, 11 and 34 this season.",
      "The meeting moved to 10:30:00:15 because of the train.",
      "I sat on the disk; it is fine. Keys were on the desk.",
      'Escape a quote with \\u0022 in JSON, like "\\u0048\\u0069".',
    ])
      expect(scanSecrets(t).hit, t).toBe(false);
  });
});

const RANDOM_BODY = "0aB9cD8eF7gH6iJ5kL4mN3oP2qR1sT0uV9wX8y";
const GHP = ["ghp", "0123456789abcdefABCDEF0123456789abcd"].join("_");
const marked = (t: string, mark: string): string => [...t].map((c) => c + mark).join("");
const codes = (t: string, f: (n: number) => string, sep: string): string =>
  [...t].map((c) => f(c.charCodeAt(0))).join(sep);
describe("disguises the first round missed", () => {
  const cases: Record<string, [string, string]> = {
    strike_through_u0336: [`token ${marked(GHP, "\u0336")}`, marked(GHP, "\u0336").slice(8, 30)],
    acute_u0301: [`token ${marked(GHP, "\u0301")}`, marked(GHP, "\u0301").slice(8, 30)],
    dot_below_u0323: [`token ${marked(GHP, "\u0323")}`, marked(GHP, "\u0323").slice(8, 30)],
    cherokee_a: ["id: \u13AAKIAIOSFODNN7EXAMPLE", "IOSFODNN7EXAMPLE"],
    lisu_g: [`Here: \uA4D6hp_${RANDOM_BODY}`, RANDOM_BODY.slice(4, 24)],
    unlisted_script: [`ⴳhp_${RANDOM_BODY}`, RANDOM_BODY.slice(4, 24)],
    codes_dash: [`${codes(SK, String, "-")}`, codes(SK.slice(13, 20), String, "-")],
    codes_zero_padded: [
      `${codes(SK, (n) => String(n).padStart(4, "0"), " ")}`,
      codes(SK.slice(13, 20), (n) => String(n).padStart(4, "0"), " "),
    ],
    codes_octal_plain: [
      `${codes(SK, (n) => n.toString(8), " ")}`,
      codes(SK.slice(13, 20), (n) => n.toString(8), " "),
    ],
    codes_binary: [`${codes(SK, (n) => n.toString(2).padStart(8, "0"), " ")}`, "01010001 00110111"],
    octal_escapes: [
      `"${codes(SK, (n) => "\\" + n.toString(8).padStart(3, "0"), "")}"`,
      "\\121\\067",
    ],
    octal_escapes_unpadded: [`"${codes(SK, (n) => "\\" + n.toString(8), "")}"`, "\\121\\67"],
    octal_escapes_echo_e: [
      `printf '%b' '${codes(SK, (n) => "\\0" + n.toString(8), "")}'`,
      "\\0121\\067",
    ],
    python_u8_escapes: [
      `"${codes(SK, (n) => "\\U" + n.toString(16).toUpperCase().padStart(8, "0"), "")}"`,
      "\\U00000051",
    ],
    c_hex_escapes_padded: [
      `"${codes(SK, (n) => "\\x" + n.toString(16).padStart(4, "0"), "")}"`,
      "\\x0051",
    ],
    percent_u_escapes: [
      `${codes(SK, (n) => "%u" + n.toString(16).padStart(4, "0"), "")}`,
      "%u0051%u0037",
    ],
    css_escapes: [`content: "${codes(SK, (n) => "\\" + n.toString(16) + " ", "")}"`, "\\51 \\37 "],
    octal_escapes_digits_only: [
      `token ${GHP.replace(/[0-9]/g, (d) => "\\" + d.charCodeAt(0).toString(8))}`,
      "abcdefABCDEF",
    ],
    base64_three_deep: [`blob: ${b64(b64(b64(SK)))}`, b64(b64(b64(SK))).slice(10, 40)],
    base64_five_deep: [
      `blob: ${b64(b64(b64(b64(b64(SK)))))}`,
      b64(b64(b64(b64(b64(SK))))).slice(10, 40),
    ],
    hex_of_base64_of_hex: [`blob ${hex(b64(hex(SK)))}`, hex(b64(hex(SK))).slice(10, 40)],
  };
  for (const [name, [text, needle]] of Object.entries(cases))
    it(`${name}: hidden`, () => {
      expect(scanSecrets(text).hit, name).toBe(true);
      const m = maskSecrets(text);
      expect(m.count).toBeGreaterThan(0);
      expect(m.text).not.toContain(needle);
      expect(scanSecrets(m.text).hit).toBe(false);
    });

  it("ordinary text with accents, other scripts, dates, versions and IDs stays clean", () => {
    for (const t of [
      "Crème brûlée, café, naïve, Ærøskøbing, Dvořák, Łódź, Nguyễn Thị Minh Khai street 2024.",
      "Ꮳ Ꮝ Ꭰ ꓐꓳꓟ ⲁⲛⲟⲕ: Cherokee, Lisu and Coptic text stays text.",
      "Release 2024-11-22, version 1.2.3-rc.4, build 20241122.0915, room 101 102 103 104 105 106 107 108.",
      "Kubernetes ServiceAccountTokenController2024 runs on node-12345 in München-Süd-Nordrhein.",
      "Version list: 10.11.12.13.14.15.16.17 and 1-2-3-4-5-6-7-8-9.",
      "\u6771\u4eacTower2024\u5e74\u306e\u8a08\u753b\u306b\u3064\u3044\u3066\u8a71\u3057\u307e\u3057\u3087\u3046\u3002",
    ])
      expect(scanSecrets(t), t).toEqual({ hit: false, kinds: [] });
  });

  it("a text that would need endless decoding is not let through unread; a shallow one is read to the end", () => {
    let deep = `${"plain words ".repeat(400)}%`;
    for (let i = 0; i < 120; i++) deep = deep.replace(/%/g, "%25");
    expect(scanSecrets(deep)).toEqual({ hit: true, kinds: ["encoded_too_deep"] });
    let shallow = `${"plain words ".repeat(400)}%`;
    for (let i = 0; i < 6; i++) shallow = shallow.replace(/%/g, "%25");
    expect(scanSecrets(shallow).hit).toBe(false);
  });
});

describe("a one-line age key hides only itself", () => {
  it("the rest of the answer stays", () => {
    const key = [
      "AGE",
      "SECRET",
      "KEY",
      "1QYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQSZQGPQYQS",
    ].join("-");
    const m = maskSecrets(`Here is the key: ${key}\nThe meeting is on Tuesday at noon.`);
    expect(m.text).toBe(
      "Here is the key: [hidden; possible password or key]\nThe meeting is on Tuesday at noon.",
    );
  });
});

describe("secret files are denied on both hosts, and their values are masked", () => {
  const names = [
    ".git-credentials",
    ".pgpass",
    "server.key",
    "master.key",
    "terraform.tfvars",
    "terraform.tfstate",
    "terraform.tfstate.backup",
    ".dev.vars",
    "kubeconfig",
    "secrets.yaml",
    ".htpasswd",
    "release.keystore",
    "app.jks",
    ".mcp.json",
    "settings.local.json",
    "service-account.json",
    "wallet.dat",
    "keystore.json",
    "AuthKey_ABC123.p8",
    ".my.cnf",
    ".vault-token",
    "prod.kubeconfig",
    "client_secret_1234-abc.apps.googleusercontent.com.json",
    "myproj-firebase-adminsdk-x1y2z.json",
    "gha-creds-0a1b2c3d.json",
    "credentials.tfrc.json",
    "application_default_credentials.json",
    ".s3cfg",
    ".boto",
    "adc.json",
    "accessTokens.json",
    "msal_token_cache.bin",
    ".passwd-s3fs",
    "rclone.conf",
    ".databrickscfg",
    "office.ovpn",
  ];
  it("Claude Code Ask's deny rules cover every name", () => {
    const denied = deniedByAskRules;
    expect(names.filter((n) => !denied(n))).toEqual([]);
    for (const p of [
      ".git/config",
      ".docker/config.json",
      ".kube/config",
      "gh/hosts.yml",
      ".gradle/gradle.properties",
      ".m2/settings.xml",
    ])
      expect(ASK_DENY_READS).toContain(`Read(**/${p})`);
  });
  it("Codex Ask and the outbound guard use the same list (no shorter copy)", () => {
    for (const re of [CODEX_SECRET_FILE, SECRET_FILE_NAMES]) {
      expect(names.filter((n) => !re.test(n))).toEqual([]);
      expect(re.test("proj/.claude/settings.local.json")).toBe(true);
      expect(re.test("proj/.git/config")).toBe(true);
      for (const ok of [
        "README.md",
        "config",
        "settings.json",
        "keyboard.ts",
        "package.json",
        "monkey.png",
      ])
        expect(re.test(ok)).toBe(false);
    }
  });
  it("the values of such files are masked", () => {
    const samples: Array<[string, string]> = [
      ["db.example.test:5432:prod:app:Tr0ub4dor&3horse", "Tr0ub4dor"],
      ['db_password = "Tr0ub4dor&3horse"', "Tr0ub4dor"],
      ["admin:$apr1$Qd2x7c9b$w1Y9nM2lH3kK5pQ8rT0uV.", "w1Y9nM2l"],
      ["bob:$2y$10$abcdefghijklmnopqrstuuJ9kQ2mXz8pL4rT8wZ1nB6cF3hJ5dS0g", "J9kQ2mXz"],
      ['"env": { "NOTION_API_KEY": "ntn_4815162342abcdefghijklmnopqrstuvwxyzABCD" }', "ntn_4815"],
      ['{"password":"Tr0ub4dor&3horse"}', "Tr0ub4dor"],
      ["https://alice:Tr0ub4dor3horse@git.test", "Tr0ub4dor"],
      ['"env": { "DATABASE_URL": "postgres://app:Tr0ub4dor3horse@db.test/prod" }', "Tr0ub4dor"],
    ];
    for (const [t, needle] of samples) expect(maskSecrets(t).text, t).not.toContain(needle);
  });
});

describe("received files", () => {
  it("names a host reads as instructions or settings are made plain; others stay", () => {
    expect(receivedFilename("CLAUDE.md")).toBe("CLAUDE.md.txt");
    expect(receivedFilename("Claude.local.md")).toBe("Claude.local.md.txt");
    expect(receivedFilename("GEMINI.md")).toBe("GEMINI.md.txt");
    expect(receivedFilename("AGENTS.override.md")).toBe("AGENTS.override.md.txt");
    expect(receivedFilename(".claude")).toBe("_claude");
    expect(receivedFilename("...")).toBe("_");
    expect(receivedFilename("report.pdf")).toBe("report.pdf");
    expect(receivedFilename("my-agents.md")).toBe("my-agents.md");
  });
  it("macOS: the file gets com.apple.quarantine; elsewhere nothing runs", () => {
    const calls: string[][] = [];
    const run = (cmd: string, args: string[]): void => void calls.push([cmd, ...args]);
    expect(markReceived("/w/f.sh", { platform: "linux", run })).toBe(false);
    expect(calls).toEqual([]);
    expect(markReceived("/w/f.sh", { platform: "darwin", run, now: () => 0x6000_0000_000 })).toBe(
      true,
    );
    expect(calls).toEqual([
      [
        "/usr/bin/xattr",
        "-w",
        "com.apple.quarantine",
        `0081;${Math.floor(0x6000_0000_000 / 1000).toString(16)};Baoboo;`,
        "/w/f.sh",
      ],
    ]);
    expect(
      markReceived("/w/f.sh", {
        platform: "darwin",
        run: () => {
          throw new Error("no xattr");
        },
      }),
    ).toBe(false);
  });
});

describe("a long reply is read in time, and nothing it held is let go", () => {
  it("one long run of letters costs about what a plain text of its length costs (it never finished before)", () => {
    const run = `${"a".repeat(100_000)} and ${"b1.".repeat(30_000)}`;
    const control = "1 ".repeat(run.length / 2);
    const cost = (t: string): number => {
      const at = performance.now();
      expect(scanSecrets(t).hit).toBe(false);
      expect(maskSecrets(t).count).toBe(0);
      return performance.now() - at;
    };
    const runs: number[] = [];
    const controls: number[] = [];
    for (let i = 0; i < 2; i++) {
      controls.push(cost(control));
      runs.push(cost(run));
    }
    expect(Math.min(...runs)).toBeLessThan(10 * Math.min(...controls) + 1_000);
  }, 600_000);
  it("a password in a URL behind a long run of letters is still found and masked", () => {
    const url = `${"x".repeat(5000)}postgres://ann:${"Pw"}9vQ2kLm7${["@", "db.example.com/app"].join("")}`;
    expect(scanSecrets(url).kinds).toContain("url_credentials");
    const m = maskSecrets(`see ${url} there`);
    expect(m.count).toBeGreaterThan(0);
    expect(m.text).not.toContain("9vQ2kLm7");
  });
});
