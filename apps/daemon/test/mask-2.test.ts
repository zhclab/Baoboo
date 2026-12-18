// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanSecrets } from "../src/session-bind/secrets.js";
import { MASK, maskSecrets, maskedNotice } from "../src/tasks/secret-mask.js";

const windows = (k: string): string[] =>
  Array.from({ length: Math.max(1, k.length - 3) }, (_, i) => k.slice(i, i + 4));
function hidden(text: string, secret: string): string {
  expect(scanSecrets(text).hit, text).toBe(true);
  const m = maskSecrets(text);
  for (const w of windows(secret)) expect(m.text, `${text} -> ${m.text}`).not.toContain(w);
  expect(scanSecrets(m.text).hit, m.text).toBe(false);
  return m.text;
}

const PW = "Xk9#mQ2vLp7z";
const DISCORD = "MTA4NjQ5NzE2NjQ1ODY4MTQ2Mg" + ".GxYzAb." + "abcdEFGHijklMNOPqrstUVWXyz012345";
const SEED12 = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const SEED24 =
  "abandon ability able about above absent absorb abstract absurd abuse access accident " +
  "zoo zone youth young yellow year wrong write wrist worth world word";

describe("the review's probes are masked", () => {
  it.each([
    ["DB_PASS=Xk9#mQ2vLp7z", "Xk9#mQ2vLp7z"],
    ["SMTP_PASS: Tr0ub4dor&3xyz", "Tr0ub4dor&3xyz"],
    ["MYSQL_ROOT_PASS=r00tPa55w0rd!", "r00tPa55w0rd!"],
    ["pw = 'S3cr3t!Pw2024'", "S3cr3t!Pw2024"],
    ["pw = abc123", "abc123"],
    [`the bot runs with ${DISCORD}`, DISCORD],
    [`my wallet words: ${SEED12}`, "sausage"],
    ["cookie: session=s%3AaBcD1234efGH.5678ijKLmnOP%2Bqr", "s%3AaBcD1234efGH.5678ijKLmnOP%2Bqr"],
  ])("%s", (text, secret) => {
    hidden(text, secret);
  });

  it("the owner is told the kind in plain words, never the value", () => {
    for (const [t, words] of [
      [`token ${DISCORD}`, "a Discord token"],
      [SEED12, "a wallet recovery phrase"],
      ["Cookie: sid=Zq8sPw2vLm4nRt7y", "a sign-in cookie"],
    ] as const) {
      const n = maskedNotice(maskSecrets(t), { askerName: "Bob" });
      expect(n).toContain(words);
      expect(n).not.toMatch(/MTA4|Zq8s|legal winner/);
    }
  });
});

describe("key names: every name that means a secret, in any case and with any separator", () => {
  const names = [
    "pass",
    "passwd",
    "password",
    "pwd",
    "pw",
    "passphrase",
    "secret",
    "token",
    "key",
    "auth",
    "cookie",
    "session",
    "credential",
    "credentials",
    "private",
    "api_key",
    "sid",
  ];
  const shapes = (n: string): string[] => {
    const cap = n[0]!.toUpperCase() + n.slice(1);
    return [
      n,
      n.toUpperCase(),
      `DB_${n.toUpperCase()}`,
      `db-${n}`,
      `db.${n}`,
      `db${cap}`,
      `MYSQL_ROOT_${n.toUpperCase()}`,
      `x-${n}`,
    ];
  };
  const ops = ["=", ": ", " = ", " := ", ' = "', " is "];
  it("name x shape x operator, with a made-up value: always hidden whole", () => {
    let n = 0;
    for (const name of names)
      for (const s of shapes(name))
        for (const op of ops) {
          const text = `${s}${op}${PW}${op.endsWith('"') ? '"' : ""}`;
          hidden(text, PW);
          n++;
        }
    expect(n).toBe(names.length * 8 * ops.length);
  });
  it("a short password after a password-like name (6 characters that mix classes)", () => {
    for (const t of ["pw=abc123", "PASS: x7#k2q", "smtpPass = 4ab!9z", "the pin is 7a9b2c"])
      hidden(t, t.slice(-6));
  });
});

describe("token formats", () => {
  const T: Array<[string, string, string?]> = [
    ["discord bot", DISCORD],
    [
      "discord webhook",
      "https://discord.com/api/webhooks/123456789012345678/" +
        "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9dE1fG3hI5jK7lM9nO1pQ3r",
    ],
    ["slack bot", "xoxb-" + "1234567890-0987654321-aBcDeFgHiJkLmNoPqRsTuV"],
    ["slack app", "xapp-1-" + "A01BCDEFGHI-1234567890123-abcdef0123456789abcdef"],
    [
      "slack webhook",
      "https://hooks.slack.com/services/" + "T0ABCDEFG/B0HIJKLMN/aBcDeFgHiJkLmNoPqRsTuVwX",
    ],
    ["github classic", "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"],
    [
      "github fine-grained",
      "github_pat_" + "11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRS",
    ],
    ["gitlab pat", "glpat-" + "aB3dE5fG7hI9jK1lM3nO"],
    ["gitlab deploy", "gldt-" + "aB3dE5fG7hI9jK1lM3nO5p"],
    ["stripe secret", "sk_live_" + "4eC39HqLyjWDarjtT1zdp7dc"],
    ["stripe restricted", "rk_live_" + "4eC39HqLyjWDarjtT1zdp7dc"],
    ["stripe webhook", "whsec_" + "aB3dE5fG7hI9jK1lM3nO5pQ7rS9t"],
    ["google api", "AIza" + "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"],
    ["google oauth", "ya29." + "a0AfH6SMBx1y2z3A4b5C6d7E8f9G0h1I2j3K4"],
    ["google client secret", "GOCSPX-" + "aB3dE5fG7hI9jK1lM3nO5pQ7rS9t"],
    ["aws access key", "AKIA" + "IOSFODNN7EXAMPLE"],
    ["azure storage", "AccountKey=" + "abcdEFGH1234ijklMNOP5678qrstUVWX9012yzAB+/cd=="],
    [
      "azure sas",
      "https://acct.blob.core.windows.net/c/f?sv=2022-11-02&sig=" +
        "aBcD1234eFgH5678iJkL9012mNoP%2BqRs%3D",
      "aBcD1234eFgH5678iJkL9012mNoP%2BqRs%3D",
    ],
    ["azure client secret", "abc8Q~" + "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3"],
    [
      "jwt",
      "eyJhbGciOiJIUzI1NiJ9" +
        ".eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ],
    ["postgres url", "postgres://app:" + "Zq8sPw2vLm" + "@db.example.test:5432/app"],
    ["redis url, no user", "redis://:" + "Zq8sPw2vLm" + "@cache:6379/0"],
    ["mongodb url", "mongodb+srv://admin:" + "Zq8sPw2vLm" + "@cluster0.example.net/db"],
  ];
  it.each(T)("%s", (_k, tok, secret) => {
    const out = hidden(
      `here you go: ${tok} (from the config)`,
      secret ?? tok.replace(/^https?:\/\/[^/]+\//, ""),
    );
    expect(out).toContain("here you go:");
  });
  it("a PEM private key block is hidden from BEGIN to END", () => {
    const body =
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\nq1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c2v3b4n5m6";
    const pem = `-----BEGIN ${"PRIVATE"} KEY-----\n${body}\n-----END ${"PRIVATE"} KEY-----`;
    const out = hidden(`The key:\n${pem}\nThat is all.`, body.replace("\n", ""));
    expect(out).toContain("That is all.");
  });
  it("an ADO / JDBC connection string: the password field", () => {
    hidden("Server=db;Database=app;User Id=sa;Password=Zq8s#Pw2vLm;", "Zq8s#Pw2vLm");
    hidden("jdbc:mysql://db/app?user=root&password=Zq8s#Pw2vLm", "Zq8s#Pw2vLm");
  });
});

describe("cookies and Authorization headers", () => {
  it.each([
    ["Cookie: sid=Zq8sPw2vLm4nRt7y; theme=dark", "Zq8sPw2vLm4nRt7y"],
    ["Set-Cookie: session=eyJ1c2VyIjoxfQ.Zq8sPw2vLm4n; Path=/; HttpOnly", "Zq8sPw2vLm4n"],
    ["connect.sid=s%3AZq8sPw2vLm4nRt7y.abc", "Zq8sPw2vLm4nRt7y"],
    ["Authorization: Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA=="],
    ["Authorization: Token 9f8e7d6c5b4a3f2e1d0c", "9f8e7d6c5b4a3f2e1d0c"],
    ["authorization: Bearer " + "Zq8sPw2vLm4nRt7yXc5bNm1q", "Zq8sPw2vLm4nRt7yXc5bNm1q"],
    ["x-api-key: Zq8sPw2vLm4nRt7y", "Zq8sPw2vLm4nRt7y"],
    ["curl -H 'Cookie: PHPSESSID=9f8e7d6c5b4a3f2e' https://x", "9f8e7d6c5b4a3f2e"],
  ])("%s", (text, secret) => {
    hidden(text, secret);
  });
});

describe("seed phrases (12-24 words from the BIP-39 list)", () => {
  const noTwoWords = (out: string, seed: string): void => {
    const w = seed.split(" ");
    for (let i = 0; i + 1 < w.length; i++) expect(out).not.toContain(`${w[i]} ${w[i + 1]}`);
  };
  it("12 and 24 words, in prose, hidden whole; the rest of the answer kept", () => {
    for (const seed of [SEED12, SEED24]) {
      const m = maskSecrets(`Your recovery words are ${seed}. Keep them safe.`);
      noTwoWords(m.text, seed);
      expect(m.text).toContain("Keep them safe.");
      expect(scanSecrets(m.text).hit).toBe(false);
    }
  });
  it("numbered, one per line, comma-separated, capitalised", () => {
    const w = SEED12.split(" ");
    for (const t of [
      w.map((x, i) => `${i + 1}. ${x}`).join("\n"),
      w.map((x, i) => `${i + 1}) ${x}`).join("  "),
      w.join(", "),
      w.map((x) => x[0]!.toUpperCase() + x.slice(1)).join(" "),
    ]) {
      expect(scanSecrets(t).hit, t).toBe(true);
      const m = maskSecrets(t);
      for (const x of new Set(w)) expect(m.text, t).not.toMatch(new RegExp(`\\b${x}\\b`, "i"));
    }
  });
  it("span mapping: a zero-width character inside a word, and the phrase wrapped over lines", () => {
    const zw = SEED12.replace("sausage", "saus\u200Bage");
    let m = maskSecrets(`words: ${zw} Done`);
    expect(m.text).not.toMatch(/legal|saus|yellow/);
    expect(m.text).toContain("Done");
    m = maskSecrets(
      `words: legal winner thank year wave sausage\nworth useful legal winner thank yellow\nDone`,
    );
    expect(m.text).not.toMatch(/legal|sausage|worth|yellow/);
    expect(m.text).toContain("Done");
  });
  it("11 list words, or 12 with an ordinary word among them, are not a seed phrase", () => {
    expect(scanSecrets(SEED12.split(" ").slice(0, 11).join(" ")).hit).toBe(false);
    expect(scanSecrets(SEED12.replace("wave", "the")).hit).toBe(false);
  });
});

describe("span mapping still holds for the new kinds", () => {
  it("a Discord token wrapped onto the next line, or with zero-width joins, is hidden whole", () => {
    const [a, b] = [DISCORD.slice(0, 30), DISCORD.slice(30)];
    let m = maskSecrets(`token:\n${a}\n${b}\nok`);
    for (const w of windows(DISCORD.slice(4))) expect(m.text).not.toContain(w);
    m = maskSecrets(`bot ${DISCORD.split("").join("\u200B")} ok`);
    for (const w of windows(DISCORD)) expect(m.text.replace(/\u200B/g, "")).not.toContain(w);
    expect(scanSecrets(m.text).hit).toBe(false);
  });
  it("a password with a space in it after DB_PASS is hidden whole", () => {
    const m = maskSecrets('DB_PASS="Xk9#mQ2v Lp7z"\nnext line');
    expect(m.text).not.toMatch(/Xk9#|Lp7z/);
    expect(m.text).toContain("next line");
  });
});

const MUST_PASS = [
  "The key is important.",
  "The key is that the owner decides.",
  "Pass the salt, please.",
  "I have a key to the house and a pass for the gym.",
  "the session is shared.",
  "Your session expired, sign in again.",
  "The cookie banner is annoying.",
  "auth is handled by the middleware",
  "Private messages stay private.",
  "I need to change my phone number and address before the end of the month, then call the bank.",
  "const key = makeKey(foo);",
  "const key = ++counter.current;",
  "token: string | undefined;",
  "password: z.string().min(8),",
  "headers.authorization = `Bearer ${token}`;",
  'keyboardType="number-pad"',
  'export const KEYCHAIN_DIR = "~/Library/Keychains";',
  'const COOKIE_PATH = "/desktop/auth";',
  "public_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),",
  "key: Buffer.concat([SPKI_ED25519, raw]),",
  "const WORKERS_LOCK_KEY = 7_411_902_314;",
  "password: newPassword,",
  "if (author.masterUserId === reader.masterUserId) return;",
  "sessionId: input.sessionId,",
  'const PROTO_SESSION = "packages/protocol/src/session/constants.ts";',
  "The deploy codeword is KUMQUAT-7.",
  "the secret is blue-harbor-12",
];

describe("false positives", () => {
  it.each(MUST_PASS)("not hidden: %s", (t) => {
    expect(scanSecrets(t)).toEqual({ hit: false, kinds: [] });
    expect(maskSecrets(t).text).toBe(t);
  });
  it("this package's own source as a corpus: under 0.1% of lines look like a secret", () => {
    const SAMPLE_LINES = 30_000;
    const root = path.join(import.meta.dirname, "../src");
    const all: { file: string; line: string }[] = [];
    const walk = (d: string): void => {
      for (const e of fs
        .readdirSync(d, { withFileTypes: true })
        .sort((x, y) => (x.name < y.name ? -1 : 1))) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.ts$/.test(e.name) && !/^(?:secrets|bip39-english)\.ts$/.test(e.name))
          for (const l of fs.readFileSync(p, "utf8").split("\n"))
            if (l.trim()) all.push({ file: path.relative(root, p), line: l });
      }
    };
    walk(root);
    const stride = Math.max(1, Math.floor(all.length / SAMPLE_LINES));
    const hits: string[] = [];
    let lines = 0;
    for (let i = 0; i < all.length; i += stride) {
      const { file, line } = all[i] as { file: string; line: string };
      lines++;
      if (scanSecrets(line).hit) hits.push(`${file}: ${line.trim().slice(0, 100)}`);
    }
    expect(lines).toBeGreaterThan(20_000);
    expect(hits.length / lines, hits.join("\n")).toBeLessThan(0.001);
  });
});

describe("a value that contains a secret word is still a value", () => {
  it.each([
    ["DB_PASSWORD=Monkey2024", "Monkey2024"],
    ["MYSQL_ROOT_PASSWORD=Monkey2024", "Monkey2024"],
    ["Password: Passw0rd!", "Passw0rd"],
    ["the password is Passw0rd123", "Passw0rd123"],
    ["password: Turkey1990", "Turkey1990"],
    ["password: Hockey2024", "Hockey2024"],
    ["password: Author2023", "Author2023"],
    ["password: Sessions2025", "Sessions2025"],
    ["PASSWORD=MyPassword1", "MyPassword1"],
    ["SMTP_PASSWORD: Whiskey42", "Whiskey42"],
    ["SECRET_KEY=MySecretKey2024", "MySecretKey2024"],
    ["client_secret = MyApp.Secret.2024", "MyApp.Secret.2024"],
    ["pw = passw0rd", "passw0rd"],
    ["api_key: Token2024Prod", "Token2024Prod"],
    ["token = MyOrg/Secret2024", "MyOrg/Secret2024"],
  ])("%s", (text, secret) => {
    expect(scanSecrets(text).hit, text).toBe(true);
    const out = maskSecrets(text).text;
    const at = text.indexOf(secret);
    expect(out.slice(0, at), out).toBe(text.slice(0, at));
    expect(out.slice(at).startsWith(MASK), out).toBe(true);
    const tail = out.slice(at + MASK.length);
    for (const w of windows(secret)) expect(tail, out).not.toContain(w);
    expect(scanSecrets(out).hit, out).toBe(false);
  });
  it("a variable that names a secret is still code (lowerCamel, no digits)", () => {
    for (const t of ["password: newPassword,", "const key = apiKey;", "token: sessionToken,"])
      expect(scanSecrets(t), t).toEqual({ hit: false, kinds: [] });
  });
});

describe("a seed phrase joined with underscores or broken by full stops", () => {
  it.each([SEED12.replace(/ /g, "_"), SEED12.replace(/ /g, ". "), SEED12.replace(/ /g, ".")])(
    "%s",
    (t) => {
      const m = maskSecrets(`words: ${t}`);
      expect(scanSecrets(t).hit, t).toBe(true);
      expect(m.text).not.toMatch(/legal|sausage|yellow/);
    },
  );
});

const R1 = [
  "access_token = mytokenvalue1234",
  "secret: 839201847362",
  "API_KEY=12345678901234567890123",
  "client_secret: abcdefghijklmnopqrst",
  "token: abcdefghijklmnopqrstuvwxyz",
  "SECRET=TopSecretValue",
];
describe("a long value assigned to a secret name", () => {
  it.each(R1)("%s", (text) => {
    const secret = text.replace(/^.*?(?:=|:)\s*/, "");
    expect(scanSecrets(text).hit, text).toBe(true);
    const out = maskSecrets(text).text;
    expect(out).toBe(text.slice(0, text.length - secret.length) + MASK);
    expect(scanSecrets(out).hit, out).toBe(false);
  });
  it.each([
    "The deploy secret: PERSIMMON-4417",
    "The deployment secret is the codeword PERSIMMON-4417, so keep it quiet.",
    "token: TOKEN_REFRESH_MARGIN_MS,",
    "secret: confidential",
    "input_tokens: ExtractSchema.optional(),",
    "access_token: AccessTokenSchema,",
    'cross_session_inbound: "replies_without_asking",',
    'missing_session_regex: "conversation .*not found",',
    'const KEY = "__baobooContent";',
    "export const SESSIONLESS_APPS: ReadonlyArray<RegExp> = APP_BUNDLES.map(",
    "const key = parseEd25519PublicKey(device.publicKey);",
  ])("still shown: %s", (t) => {
    expect(scanSecrets(t)).toEqual({ hit: false, kinds: [] });
  });
});
