// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const CLI = {
  setup: "baoboo setup",
  pair: "baoboo pair",
  share: "baoboo share",
  stopSharing: "baoboo stop-sharing",
  allowFriends: "baoboo allow",
  keepOnline: "baoboo run",
  checkup: "baoboo doctor",
} as const;

export const INSTALLED_NEXT_STEP = (): string => `Baoboo is installed. Next, run:\n  ${CLI.setup}`;

export const WAITING_IN_APP = {
  device:
    "Open the connect request in Baoboo. Check that the first two groups match the start of the code above. Then type the full code on the page and click Connect. If they differ, click Not mine.",
  share:
    'Open the Baoboo app: a card says "A conversation is waiting for you to share it". Click Review, check it, then click Confirm.',
} as const;

export function pairApprovalLink(pageBase: string, code: string): string {
  return `${pageBase.replace(/\/+$/, "")}/pair#code=${encodeURIComponent(code)}`;
}

export const REOPEN_ONCE =
  "Close and reopen this conversation once. In Claude Code, type:\n  /exit\nThen, in the same Terminal window, run:\n  claude --resume\nChoose the conversation you just closed.";

export const CLAUDE_CODE_PAGE = "https://claude.com/claude-code";

export const SETUP_SAID_NEXT_STEP_EXIT = 4;

export const SETUP_BY_TOKEN = {
  connecting: "Connecting to your Baoboo account.",
  checkCode: (code: string): string => `Check code: ${code}`,
  clickConnect:
    "The Baoboo page shows the first two groups. Check that they match the start of this Terminal code. Then type the full code on the page and click Connect. If they differ, click Not mine. Once Baoboo confirms it refused the request, click Copy and paste the new command into Terminal on your Mac.",
  reopenOpen:
    "Claude Code was already open, so close and reopen it once first. In Claude Code, type:\n  /exit\nThen, in the same Terminal window, run:\n  claude --resume\nChoose the conversation you just closed.",
  reopenMaybe:
    "If Claude Code is already open, close and reopen it once first. In Claude Code, type:\n  /exit\nThen, in the same Terminal window, run:\n  claude --resume\nChoose the conversation you just closed.",
  openInOne: "Claude Code is open in this folder:",
  openInMany: "Claude Code is open in these folders:",
  done: "Setting up Claude Code… done. Go back to the Baoboo page for the last step.",
  tokenVoid:
    "The code in this setup command is no longer usable, so this attempt did not connect. Go back to the Baoboo page you copied it from. Click Copy for a fresh command, then paste the new line into Terminal.",
  notConfirmed:
    "This setup attempt timed out and can no longer connect. Start setup again with a fresh command from the Baoboo page. If Baoboo shows this attempt as connected, open the AI in My AIs, choose Settings, then Connect another computer for a fresh command.",
  notMine:
    "Baoboo stopped connecting. Check that the AI is still in your account, then copy a fresh command from the Baoboo page if you want to connect this computer.",
  noClaude: `Baoboo couldn't find Claude Code on this computer. The Claude app alone is not enough. Install Claude Code from ${CLAUDE_CODE_PAGE}, then open a new Terminal window, type this there and press Return:\n  ${CLI.setup}`,
  claudeWontStart: (command?: string): string =>
    command
      ? `Claude Code couldn't start. To see the error, run the Claude Code command Baoboo tried:\n  ${command}\nOnce Claude Code starts, run this command to finish setup:\n  ${CLI.setup}`
      : `Claude Code couldn't start. To check which Claude Code program Baoboo can find, run:\n  ${CLI.checkup}\nOnce Claude Code starts, run this command to finish setup:\n  ${CLI.setup}`,
  toolsFailed: (why: string): string =>
    `Couldn't set up Claude Code. Details: ${why}. To try again, type this here and press Return:\n  ${CLI.setup}`,
  tokenBad: "This command is not complete. Copy it again from the Baoboo page.",
  tooOld: `This copy of Baoboo is too old to connect. To get a current copy, open heybaoboo.com and follow the install steps for your computer. Then copy a fresh setup command from the Baoboo page.`,
  failed: (why: string): string =>
    `Couldn't connect this computer (${why}). Follow the error shown, or to check this computer, type this here and press Return:\n  ${CLI.checkup}`,
  noLoginItem: `This setup didn't turn on starting at login. To start Baoboo now in this Terminal window, type this here and press Return:\n  ${CLI.keepOnline}`,
} as const;
