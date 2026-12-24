// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { clearTimeout, setTimeout } from "node:timers";

export const FIXTURE_HOLDER_SOURCE = [
  'const { createInterface } = require("node:readline");',
  "const input = createInterface({ input: process.stdin, terminal: false });",
  'input.on("line", (line) => process.stdout.write(line + "\\n"));',
  "",
].join("\n");

export function ownFixtureChild(args, { home, tmp, timeoutMs = 4_000 }) {
  const child = spawn(process.execPath, args, {
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: tmp },
  });
  const output = createInterface({ input: child.stdout, terminal: false });
  let pending;
  let problem;
  let closing;
  const settle = (error) => {
    if (!pending) return;
    const { resolve, reject, timer } = pending;
    pending = undefined;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve();
  };
  const onProblem = (error) => {
    problem = error;
    settle(error);
  };
  child.on("error", onProblem);
  child.stdin.on("error", onProblem);
  output.on("error", onProblem);
  output.on("line", (line) => {
    if (line === pending?.challenge) settle();
  });
  const closed = new Promise((resolve) => {
    child.once("close", (code, signal) => {
      settle(new Error("The owned fixture exited before acknowledging its pipe."));
      resolve({ code, signal });
    });
  });

  return {
    pid: child.pid,
    verify() {
      if (closing || problem || !child.stdin.writable || pending) {
        return Promise.reject(new Error("The fixture's owned pipe is not available."));
      }
      const challenge = "fixture-ping-" + randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => settle(new Error("Fixture pipe ownership was not verified.")),
          timeoutMs,
        );
        pending = { challenge, resolve, reject, timer };
        child.stdin.write(challenge + "\n", (error) => {
          if (error) onProblem(error);
        });
      });
    },
    close() {
      closing ??= (async () => {
        if (child.stdin.writable) child.stdin.end();
        let timer;
        try {
          const { code, signal } = await Promise.race([
            closed,
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("The owned fixture did not retire on EOF; no signal sent.")),
                timeoutMs,
              );
            }),
          ]);
          if (problem || code !== 0 || signal) {
            throw new Error("The owned fixture did not close normally.", { cause: problem });
          }
        } finally {
          clearTimeout(timer);
          output.close();
          child.stdin.destroy();
          child.stdout.destroy();
          child.unref();
        }
      })();
      return closing;
    },
  };
}
