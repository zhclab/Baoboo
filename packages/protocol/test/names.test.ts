// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  CreateAgentRequestSchema,
  CreateGroupRequestSchema,
  CreateUploadRequestSchema,
  PairRequestSchema,
  PatchGroupRequestSchema,
  PatchMeRequestSchema,
  cleanVisibleText,
  nameLook,
} from "../src/index.js";
import { ROUTES } from "../src/http.js";

const ZWSP = "​";
const RLO = "‮";

describe("names are cleaned at the boundary", () => {
  it("a zero-width, bidi or control character in a display name is removed (1: 'Alice\\u200B')", () => {
    for (const raw of [
      `Alice${ZWSP}`,
      `Al${RLO}ice`,
      "Alice⁦",
      "Ali­ce",
      "Alice\u0007",
      "﻿Alice",
      "Alice\u3164",
    ])
      expect(PatchMeRequestSchema.parse({ display_name: raw }).display_name).toBe("Alice");
    expect(CreateAgentRequestSchema.parse({ display_name: `Bot${ZWSP}` }).display_name).toBe("Bot");
    expect(ROUTES.agents_patch.body!.parse({ display_name: `Bot${RLO}` })).toMatchObject({
      display_name: "Bot",
    });
  });
  it("NFKC: a full-width or compatibility form is stored as its plain form", () => {
    expect(
      PatchMeRequestSchema.parse({ display_name: "\uFF21\uFF4C\uFF49\uFF43\uFF45" }).display_name,
    ).toBe("Alice");
    expect(cleanVisibleText("ﬁona")).toBe("fiona");
  });
  it("a name of only invisible characters is refused (it would show as nothing)", () => {
    expect(PatchMeRequestSchema.safeParse({ display_name: `${ZWSP}${RLO}\u3164` }).success).toBe(
      false,
    );
  });
  it("spaces: runs become one, the ends are trimmed, a newline is a space", () => {
    expect(cleanVisibleText("  Ann \n\t Lee  ")).toBe("Ann Lee");
  });
  it("ordinary names are never restricted: accents, CJK, Cyrillic, emoji with joiners, skin tones, keycaps and flag tags", () => {
    const names = [
      "José Müller",
      "\u738B\u5C0F\u660E",
      "\u3055\u304F\u3089",
      "\uAE40\uBBFC\uC900",
      "Анна",
      "Ελένη",
      "مریم",
      "👩‍💻 Dev",
      "👨‍👩‍👧",
      "👋🏽 Sam",
      "❤️",
      "1️⃣",
      "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
      "\u845B\u{E0100}",
    ];
    for (const n of names)
      expect(PatchMeRequestSchema.parse({ display_name: n }).display_name).toBe(
        n.normalize("NFKC"),
      );
  });
  it("a joiner that is not between two emoji goes", () => {
    expect(cleanVisibleText("Al‍ice")).toBe("Alice");
    expect(cleanVisibleText("Alice️")).toBe("Alice");
  });
  it("the other names people read are cleaned too: a device name and a group name", () => {
    expect(PairRequestSchema.shape.device_name.parse(`Mac${RLO}Book`)).toBe("MacBook");
    expect(CreateGroupRequestSchema.shape.name.parse(`Team${ZWSP}`)).toBe("Team");
    expect(PatchGroupRequestSchema.shape.name.parse(`Team${RLO}`)).toBe("Team");
  });
});

describe("attachment file names", () => {
  const base = {
    conversation_id: "0190a000-0000-7000-8000-000000000001",
    mime: "application/pdf",
    size_bytes: 10,
  };
  it("a bidi override cannot turn 'invoice\\u202Ecod.exe' into a look of 'invoiceexe.doc'", () => {
    expect(
      CreateUploadRequestSchema.parse({ ...base, filename: `invoice${RLO}cod.exe` }).filename,
    ).toBe("invoicecod.exe");
  });
  it("ordinary file names stay", () => {
    for (const f of ["report 2026.pdf", "\u5C65\u6B74\u66F8.pdf", "café menu.docx"])
      expect(CreateUploadRequestSchema.parse({ ...base, filename: f }).filename).toBe(f);
  });
  it("a file name of only invisible characters is refused", () => {
    expect(
      CreateUploadRequestSchema.safeParse({ ...base, filename: `${RLO}${ZWSP}` }).success,
    ).toBe(false);
  });
});

describe("nameLook tells look-alike names apart", () => {
  it("Cyrillic and Greek look-alikes, digits and case look the same as the Latin name", () => {
    const alice = nameLook("Alice");
    for (const n of [
      "Аlice",
      "ALICE",
      "Alicе",
      "AIice",
      "A1ice",
      "Alicé",
      `Alice${ZWSP}`,
      "\uFF21\uFF4C\uFF49\uFF43\uFF45",
    ])
      expect(nameLook(n)).toBe(alice);
    expect(nameLook("Ηank")).toBe(nameLook("Hank"));
    expect(nameLook("rnary")).toBe(nameLook("mary"));
  });
  it("different names do not collide", () => {
    expect(nameLook("Alice")).not.toBe(nameLook("Alina"));
    expect(nameLook("\u738B\u5C0F\u660E")).not.toBe(nameLook("\u738B\u5C0F\u7EA2"));
  });
});
