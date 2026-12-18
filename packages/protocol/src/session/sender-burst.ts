// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const SENDER_BURST_DEFAULT = Object.freeze({
  wait_after_per_minute: 20,
  per_minute: 90,
  per_hour: 2400,
});

export const SENDER_BURST_WAIT_STATUS_TEXT =
  "Baoboo received this message. It may wait before reaching the AI.";

export const SENDER_BURST_STATUS_TEXT =
  "This message is in the chat. The AI didn't get this question. Wait a minute or less before trying again.";

export const SENDER_BURST_HOUR_STATUS_TEXT =
  "This message is in the chat. The AI didn't get this question. Wait up to an hour before trying again.";
