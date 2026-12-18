// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { formatBaobooId, quoteName } from "@baoboo/protocol";
import { askYesNo } from "../core/ask.js";
import { officialServerOnly, TEST_PAIR_ANSWER_ENV } from "../core/buildflags.js";

export interface PairingOwnerName {
  display_name: string;
  handle: string;
}

export type ConfirmPairingOwner = (owner: PairingOwnerName) => Promise<boolean>;

const thisComputer = (platform: NodeJS.Platform = process.platform): string =>
  platform === "darwin" ? "this Mac" : "this computer";

export const pairOwnerWarning = (handle: string): string =>
  `Only say yes if ${formatBaobooId(handle)} matches the Baoboo ID on your Me tab. If someone sent you this, say no.`;

export const PAIR_KEY_HINT = "Press y to connect. Return or any other key stops.";

export function pairOwnerQuestion(
  o: PairingOwnerName,
  platform: NodeJS.Platform = process.platform,
): string {
  return (
    `${pairOwnerWarning(o.handle)}\n` +
    `${PAIR_KEY_HINT}\n` +
    `Connect ${thisComputer(platform)} to ${quoteName(o.display_name)} (Baoboo ID ${formatBaobooId(o.handle)})? [y/N] `
  );
}

export const pairAnswerIsYes = (a: string): boolean => /^\s*(y|yes)\s*$/i.test(a);

export const PAIR_NO_TERMINAL = (platform: NodeJS.Platform = process.platform): string =>
  `Connecting ${thisComputer(platform)} needs your answer in Terminal, so nothing was added. Open Terminal, paste the command from the Baoboo page there and press Return.`;

export const PAIR_START_NO_TERMINAL = (platform: NodeJS.Platform = process.platform): string =>
  `Connecting ${thisComputer(platform)} needs your answer in Terminal, so nothing was added. Open Terminal yourself and run:\n  baoboo setup`;

export const PAIR_DECLINED = (
  o: PairingOwnerName,
  platform: NodeJS.Platform = process.platform,
): string =>
  `Nothing was added: ${thisComputer(platform)} was not connected to ${quoteName(o.display_name)}. If someone else sent you this command, do not run it again. To connect your own AI, copy the command from your own Baoboo page.`;

export const TEST_PAIR_ANSWER = TEST_PAIR_ANSWER_ENV;

export function terminalPairConfirm(
  env: NodeJS.ProcessEnv = process.env,
  io: {
    isTty?: boolean;
    officialOnly?: boolean;
    ask?: (q: string) => Promise<string>;
    platform?: NodeJS.Platform;
  } = {},
): ConfirmPairingOwner | undefined {
  const tty = io.isTty ?? (!!process.stdin.isTTY && !!process.stdout.isTTY);
  if (tty) {
    const ask = io.ask;
    if (ask) return async (o) => pairAnswerIsYes(await ask(pairOwnerQuestion(o, io.platform)));
    return (o) => askYesNo(pairOwnerQuestion(o, io.platform));
  }
  if (!(io.officialOnly ?? officialServerOnly())) {
    const a = env[TEST_PAIR_ANSWER] ?? process.env[TEST_PAIR_ANSWER];
    if (a === "yes" || a === "no") return async () => a === "yes";
  }
  return undefined;
}

export async function confirmPairingOwner(
  owner: PairingOwnerName,
  confirm: ConfirmPairingOwner | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (!confirm)
    throw Object.assign(new Error(PAIR_NO_TERMINAL(platform)), { code: "pair_no_terminal" });
  if (!(await confirm(owner)))
    throw Object.assign(new Error(PAIR_DECLINED(owner, platform)), { code: "pair_declined" });
}
