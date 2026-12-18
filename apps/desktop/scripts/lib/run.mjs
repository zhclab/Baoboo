// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

export function withCargoEnv(env = process.env) {
  const cargoBin = path.join(os.homedir(), ".cargo", "bin");
  return { ...env, PATH: `${cargoBin}${path.delimiter}${env.PATH ?? ""}` };
}

export function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit", ...opts });
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(new Error(`${cmd} ${args.join(" ")} exited with ${code ?? signal}`)),
    );
  });
}
