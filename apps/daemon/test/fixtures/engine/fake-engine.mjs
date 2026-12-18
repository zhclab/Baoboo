// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, setTimeout, setInterval, clearInterval */
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_ENGINE_DIR;
const actor = process.argv[process.argv.indexOf("--agent") + 1];
const f = (n) => path.join(dir, `${actor}.${n}`);
const mode = (() => {
  try {
    return fs.readFileSync(f("mode"), "utf8").trim();
  } catch {
    return "ok";
  }
})();
fs.writeFileSync(f(`${process.pid}.started`), mode);
const send = (m) => process.connected && process.send(m);
if (mode === "held") process.exit(3);
if (mode === "ended") process.exit(4);
if (mode === "replaced") process.exit(11);
if (mode === "unusable") {
  process.stdout.write(
    '1000 0001 is set to run in "nope", which Baoboo does not know on this computer.\n',
  );
  process.exit(10);
}
if (mode === "crash") setTimeout(() => process.exit(1), 150);
send({ t: "up", boundMs: 4000 });
send({ t: "rt", state: "connecting" });
setTimeout(() => send({ t: "rt", state: "online" }), 50);
if (mode === "busy" || mode === "stuck") send({ t: "busy", n: 1 });
if (mode === "ask") {
  const go = setInterval(() => {
    if (!fs.existsSync(f("go"))) return;
    clearInterval(go);
    send({
      t: "ask",
      id: "q1",
      kind: "roster",
      data: {
        id: "0123456789abcdef0123456789abcdef",
        ai: { actor_id: actor, baoboo_id: "1000 0001" },
        reason: "initial",
        friends: [{ actor_id: "f1", name: "Ann", baoboo_id: "2222 3333", kind: "person" }],
      },
    });
  }, 25);
}
if (mode === "approve" || mode === "approve-cancel") {
  const go = setInterval(() => {
    if (!fs.existsSync(f("go"))) return;
    clearInterval(go);
    send({
      t: "ask",
      id: "a1",
      kind: "approval",
      data: {
        v: 2,
        op: "approve",
        nonce: "n0nce",
        key_dir: "/k",
        prev: null,
        next_doc: "{}",
        hints: {},
        timeout_s: 60,
      },
    });
    if (mode === "approve-cancel") setTimeout(() => send({ t: "ask_cancel", id: "a1" }), 300);
  }, 25);
}
if (mode === "window") setTimeout(() => send({ t: "window", kind: "roster", open: true }), 100);
if (mode === "windows") {
  const steps = [
    { kind: "roster", open: true },
    { kind: "approval", open: true },
    { kind: "approval", open: false },
    { kind: "roster", open: false },
  ];
  let n = 0;
  const tick = setInterval(() => {
    if (n >= steps.length) return clearInterval(tick);
    if (!fs.existsSync(f("step" + n))) return;
    send({ t: "window", ...steps[n] });
    n++;
  }, 25);
}
const keep = setInterval(() => undefined, 1000);
let draining = false;
const drain = (boundMs) => {
  if (draining) return;
  draining = true;
  if (mode === "stuck") return;
  const end = Date.now() + (boundMs ?? 4000);
  const tick = () => {
    const done = mode !== "busy" || fs.existsSync(f("done"));
    if (done || Date.now() >= end) {
      fs.writeFileSync(f(`${process.pid}.drained`), done ? "idle" : "bound");
      clearInterval(keep);
      process.exit(0);
    }
    setTimeout(tick, 50);
  };
  tick();
};
process.on("message", (m) => {
  if (m?.t === "drain") drain(m.boundMs);
  if (m?.t === "answer")
    fs.writeFileSync(
      f("answer"),
      typeof m.answer === "string" ? m.answer : JSON.stringify(m.answer),
    );
});
process.on("disconnect", () => drain());
