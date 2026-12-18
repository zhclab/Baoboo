// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, fetch, Buffer, console */
import fs from "node:fs";
import path from "node:path";

const inputs = process.env.STUB_DIR;
const dir = process.env.STUB_OUT ?? inputs;
fs.mkdirSync(dir, { recursive: true });
let n = 1;
for (; ; n++) {
  try {
    fs.closeSync(fs.openSync(path.join(dir, `claim.${n}`), "wx"));
    break;
  } catch {
  }
}
const argv = process.argv.slice(2);
fs.writeFileSync(path.join(dir, `args.${n}`), JSON.stringify(argv));
fs.writeFileSync(path.join(dir, `env.${n}`), JSON.stringify(process.env));
fs.writeFileSync(path.join(dir, `cwd.${n}`), process.cwd());
const chunks = [];
if (!process.argv.includes("--no-stdin")) for await (const c of process.stdin) chunks.push(c);
const stdin = Buffer.concat(chunks).toString("utf8");
fs.writeFileSync(path.join(dir, `stdin.${n}`), stdin);
const mode = (() => {
  try {
    return fs.readFileSync(path.join(inputs, "mode"), "utf8").trim();
  } catch {
    return "reply";
  }
})();
const text = stdin || argv.join(" ");
const chat = /chat_id=([0-9a-f-]+)/.exec(text)?.[1] ?? "";
const sidIdx = argv.indexOf("--session");
const sid = sidIdx >= 0 ? argv[sidIdx + 1] : `stub-session-${n}`;
const isResume = argv.includes("--resume-flag");

const wordFile = path.join(dir, "word");
const word = /code word ([A-Z]+-\d+)/.exec(text)?.[1];
if (word) fs.writeFileSync(wordFile, word);
const remembered = (() => {
  try {
    return fs.readFileSync(wordFile, "utf8");
  } catch {
    return "";
  }
})();

async function reply(t) {
  await fetch(process.env.STUB_MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.STUB_MCP_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "im_send_message", arguments: { chat_id: chat, text: t } },
    }),
  });
}

if (mode === "empty") process.exit(0);
if (mode === "slow_quiet") await new Promise((r) => globalThis.setTimeout(r, 1500));
if (mode === "fail") {
  console.error("boom");
  process.exit(3);
}
if (mode === "status_error") {
  console.log(JSON.stringify({ status: "ERROR", message: "quota exceeded", session: sid }));
  process.exit(0);
}
if (mode === "missing_session" && isResume) {
  console.error("conversation not found");
  process.exit(1);
}
if (mode === "hang") {
  const p = (await import("node:child_process")).spawn("sleep", ["60"], { stdio: "ignore" });
  fs.writeFileSync(path.join(dir, `child.${n}.tmp`), String(p.pid));
  fs.renameSync(path.join(dir, `child.${n}.tmp`), path.join(dir, `child.${n}`));
  await new Promise(() => undefined);
}
if (mode === "approve") {
  const r = await fetch(process.env.STUB_MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.STUB_MCP_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "approve", arguments: { tool_name: "Bash", input: { command: "ls" } } },
    }),
  });
  fs.writeFileSync(path.join(dir, `approve.${n}`), await r.text());
}
if (mode === "reply_then_error") {
  await reply("half an answer");
  console.log(JSON.stringify({ status: "ERROR", message: "quota exceeded", session: sid }));
  process.exit(0);
}
if (mode === "send_refused") {
  await fetch(process.env.STUB_MCP_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.STUB_MCP_TOKEN}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "im_send_message",
        arguments: { chat_id: "0193a5c2-7b1e-7000-8000-0000000cdead", text: "x" },
      },
    }),
  });
  process.exit(0);
}
if (mode === "reply" || mode === "approve")
  await reply(
    remembered && text.includes("What was the code word")
      ? `the word is ${remembered}`
      : `stub reply ${n}`,
  );
console.log("some log line");
console.log(
  JSON.stringify({
    status: "OK",
    session: process.env.STUB_NEW_ID ? `new-${n}` : sid,
    tokens: { in: 11, out: 22 },
  }),
);
