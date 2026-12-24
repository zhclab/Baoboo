// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

export const HELD_SCRUB =
  "text = NULL, file_path = NULL, detail = '', mentions = '[]', content_sha = NULL";

export const relayTextMark = (text: string): string =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

export function dropHeldOfChat(db: Database.Database, conversationId: string): string[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'bind_held'").get()) return [];
  const where = "(conversation_id = ? OR chat_id = ?)";
  const cards = db
    .prepare(
      `SELECT request_id FROM bind_held WHERE ${where} AND request_id IS NOT NULL AND state != 'sent'`,
    )
    .all(conversationId, conversationId) as Array<{ request_id: string }>;
  db.prepare(`DELETE FROM bind_held WHERE ${where}`).run(conversationId, conversationId);
  return cards.map((c) => c.request_id);
}

export const K_ORPHAN_CARDS = "held.orphan_cards";

export function parseCardIds(raw: string | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
