// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { MASK, MASKED_ANSWER, MASKED_LINE, MASKED_WHOLE } from "@baoboo/protocol";
import {
  foldLookalikes,
  scanSecrets as scanLabelled,
  secretSpans,
} from "../session-bind/secrets.js";
import { readerText, scanForOthers as scanAll, unlabelledSpans } from "./secret-unlabelled.js";

export { MASK, MASKED_ANSWER, MASKED_LINE, MASKED_WHOLE };

export interface Masked {
  text: string;
  count: number;
  kinds: string[];
  whole: boolean;
}

function joinedSpans(
  text: string,
  drop: RegExp,
): Array<{ start: number; end: number; kind: string }> {
  const at: number[] = [];
  let joined = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (drop.test(c)) continue;
    at.push(i);
    joined += c;
  }
  if (joined === text) return [];
  return secretSpans(foldLookalikes(joined), true)
    .filter((sp) => sp.end > sp.start)
    .map((sp) => ({ start: at[sp.start]!, end: at[sp.end - 1]! + 1, kind: sp.kind }));
}

type Scan = (t: string) => { hit: boolean; kinds: string[] };
type Spans = (t: string) => Array<{ start: number; end: number; kind: string }>;

export function maskSecrets(text: string, whole: string = MASKED_WHOLE): Masked {
  const shown = readerText(text);
  if (shown !== text) {
    const m = maskWritten(shown, whole);
    if (m.count > 0 || m.whole) return m;
  }
  return maskWritten(text, whole);
}

function maskWritten(text: string, whole: string): Masked {
  const a = maskPass(text, scanLabelled, (t) => secretSpans(t), whole);
  if (a.whole) return a;
  const b = maskPass(a.text, scanAll, unlabelledSpans, whole);
  if (b.whole) return { ...b, kinds: [...new Set([...a.kinds, ...b.kinds])] };
  return {
    text: b.text,
    count: a.count + b.count,
    kinds: [...new Set([...a.kinds, ...b.kinds])],
    whole: false,
  };
}

function maskPass(text: string, scanSecrets: Scan, spansOf: Spans, whole: string): Masked {
  const first = scanSecrets(text);
  if (!first.hit) return { text, count: 0, kinds: [], whole: false };
  const kinds = new Set(first.kinds);
  const direct = spansOf(foldLookalikes(text));
  const blocks = direct.filter(
    (s) => s.kind === "private_key_block" || s.kind === "pgp_or_cert_block",
  );
  const joined = joinedSpans(text, /\s/).map((sp) => {
    const b = blocks.find((k) => sp.start >= k.start && sp.start < k.end);
    return b ? { ...sp, end: Math.min(sp.end, b.end) } : sp;
  });
  const spans = [...direct, ...joined].sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  let count = 0;
  for (let i = 0; i < spans.length;) {
    let { start, end } = spans[i]!;
    kinds.add(spans[i]!.kind);
    let j = i + 1;
    while (j < spans.length && spans[j]!.start <= end) {
      end = Math.max(end, spans[j]!.end);
      kinds.add(spans[j]!.kind);
      j++;
    }
    if (start < at) start = at;
    out += text.slice(at, start) + MASK;
    at = end;
    count++;
    i = j;
  }
  out += text.slice(at);
  if (scanSecrets(out).hit) {
    out = out
      .split("\n")
      .map((l) => {
        if (!scanSecrets(l).hit) return l;
        count++;
        return MASKED_LINE;
      })
      .join("\n");
  }
  if (scanSecrets(out).hit) return { text: whole, count: 1, kinds: [...kinds], whole: true };
  return { text: out, count, kinds: [...kinds], whole: false };
}

const KIND_WORDS: Record<string, string> = {
  private_key_block: "a private key",
  pgp_or_cert_block: "a private key",
  aws_access_key: "an AWS access key",
  github_token: "a GitHub token",
  gitlab_token: "a GitLab token",
  slack_token: "a Slack token",
  stripe_key: "a Stripe key",
  anthropic_or_openai_key: "an API key",
  google_api_key: "a Google API key",
  google_oauth: "a Google sign-in token",
  npm_token: "an npm token",
  sendgrid_key: "a SendGrid key",
  twilio_key: "a Twilio key",
  shopify_token: "a Shopify token",
  telegram_bot_token: "a Telegram bot token",
  huggingface_token: "a Hugging Face token",
  jwt: "a sign-in token",
  bearer_token: "a sign-in token",
  url_credentials: "a password in a web address",
  service_account_key: "a service account key",
  assigned_secret: "a password or key",
  stated_secret: "a password",
  keyword_near_high_entropy: "a password or key",
  discord_token: "a Discord token",
  azure_key: "an Azure key",
  cookie_header: "a sign-in cookie",
  authorization_header: "a sign-in token",
  seed_phrase: "a wallet recovery phrase",
  password_shaped: "a password",
  bare_token: "a key or token",
  spelled_out_secret: "a password or key spelled out",
  pypi_token: "a PyPI token",
  digitalocean_token: "a DigitalOcean token",
  linear_key: "a Linear key",
  supabase_token: "a Supabase token",
  doppler_token: "a Doppler token",
  postman_key: "a Postman key",
  mailgun_key: "a Mailgun key",
  databricks_token: "a Databricks token",
  vault_token: "a Vault token",
  new_relic_key: "a New Relic key",
  grafana_token: "a Grafana token",
};

export const MASKED_NOTICE_PREFIX = "Baoboo hid ";

export function maskedNotice(m: Masked, where: { askerName: string }): string {
  const what = [...new Set(m.kinds.map((k) => KIND_WORDS[k] ?? "a password or key"))].join(", ");
  const n = m.whole ? "the whole answer" : m.count === 1 ? "1 place" : `${m.count} places`;
  return `${MASKED_NOTICE_PREFIX}${what} (${n}) in an answer to ${where.askerName} in this chat before sending it. Check the answer in the chat.`;
}
