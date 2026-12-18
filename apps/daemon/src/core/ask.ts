// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import readline from "node:readline";

export function askLine(
  q: string,
  io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {},
): Promise<string> {
  const rl = readline.createInterface({
    input: io.input ?? process.stdin,
    output: io.output ?? process.stdout,
  });
  return new Promise<string>((resolve) => {
    let done = false;
    const finish = (a: string): void => {
      if (done) return;
      done = true;
      rl.close();
      resolve(a);
    };
    rl.once("close", () => finish(""));
    rl.question(q, (a) => finish(a));
  });
}

export const ASK_SETTLE_MS = 300;

export interface TerminalIo {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  settleMs?: number;
}

type RawInput = NodeJS.ReadStream;
const isRawTerminal = (input: NodeJS.ReadableStream): input is RawInput =>
  !!(input as RawInput).isTTY && typeof (input as RawInput).setRawMode === "function";
const shown = (io: TerminalIo): boolean => io.output !== undefined || !!process.stdout.isTTY;

function settleThenRead(
  input: RawInput,
  output: NodeJS.WritableStream,
  q: string,
  settleMs: number,
  on: { ready: () => void; data: (s: string) => void; end: () => void },
): () => void {
  let open = false;
  const onData = (d: Buffer | string): void => {
    if (!open) return;
    on.data(typeof d === "string" ? d : d.toString("utf8"));
  };
  const onEnd = (): void => on.end();
  output.write(q);
  input.setRawMode(true);
  input.on("data", onData);
  input.once("end", onEnd);
  input.resume();
  let imm: NodeJS.Immediate | undefined;
  const timer = setTimeout(() => {
    imm = setImmediate(() => {
      open = true;
      on.ready();
    });
  }, settleMs);
  return () => {
    clearTimeout(timer);
    if (imm) clearImmediate(imm);
    input.removeListener("data", onData);
    input.removeListener("end", onEnd);
  };
}

export function askKey(q: string, io: TerminalIo = {}): Promise<string> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  if (!isRawTerminal(input) || !shown(io)) {
    output.write(`${q}\n`);
    return Promise.resolve("");
  }
  return new Promise<string>((resolve) => {
    const wasRaw = input.isRaw;
    let done = false;
    const finish = (a: string): void => {
      if (done) return;
      done = true;
      stop();
      input.setRawMode(wasRaw);
      input.pause();
      output.write(`${/^[\x20-\x7e]$/.test(a) ? a : ""}\n`);
      resolve(a);
    };
    const stop = settleThenRead(input, output, q, io.settleMs ?? ASK_SETTLE_MS, {
      ready: () => undefined,
      data: (s) => {
        const keys = [...s];
        finish(s === "\r" || s === "\n" || keys.length !== 1 ? "" : (keys[0] as string));
      },
      end: () => finish(""),
    });
  });
}

export async function askYesNo(q: string, io: TerminalIo = {}): Promise<boolean> {
  return /^[yY]$/.test(await askKey(q, io));
}

export function askTypedLine(q: string, io: TerminalIo = {}): Promise<string> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  if (!isRawTerminal(input)) return askLine(q, io);
  if (!shown(io)) {
    output.write(`${q}\n`);
    return Promise.resolve("");
  }
  return new Promise<string>((resolve) => {
    const wasRaw = input.isRaw;
    let done = false;
    let rl: readline.Interface | undefined;
    const finish = (a: string): void => {
      if (done) return;
      done = true;
      stop();
      rl?.close();
      input.setRawMode(wasRaw);
      input.pause();
      if (!rl) output.write("\n");
      resolve(a);
    };
    const stop = settleThenRead(input, output, q, io.settleMs ?? ASK_SETTLE_MS, {
      ready: () => {
        stop();
        rl = readline.createInterface({ input, output, terminal: true });
        rl.once("close", () => finish(""));
        rl.question(q, (a) => finish(a));
      },
      data: () => undefined,
      end: () => finish(""),
    });
  });
}
