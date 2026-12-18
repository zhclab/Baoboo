// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { ApiError, DaemonOfflineError, errorFromResponse, localError } from "../src/api/errors.js";
import { cliErrorText, failedText } from "../src/core/cli-error.js";
import { errorMessage } from "../src/core/util.js";
import { updateCommand } from "../src/commands/update.js";
import { GATE_SENTENCES, cliGateRole, updatePassesGate } from "../src/core/migrate/gate.js";
import { render } from "../src/commands/doctor.js";
import { localAskLine } from "../src/tasks/preflight/checks.js";
import { ProposalError, proposeAudiences } from "../src/session-bind/grants-propose.js";

const commandLines = (text: string): string[] =>
  text.split("\n").filter((l) => /^\s{2,}(baoboo|claude|npm) /.test(l));
const noCommandInSentence = (text: string): void => {
  for (const l of text.split("\n").filter((x) => !/^\s{2,}\S/.test(x))) {
    expect(l).not.toMatch(/`/);
    expect(l).not.toMatch(/\b(run|Run|type|Type)\b:?\s+(baoboo|claude|npm) /);
  }
};

describe("an error that reaches the top of `baoboo`", () => {
  it("the server out of reach: a plain sentence with the next step, no Details", () => {
    const t = cliErrorText(
      new DaemonOfflineError(new Error("connect ECONNREFUSED 192.0.2.12:443")),
    );
    const [first, ...rest] = t.split("\n");
    expect(first).toBe(
      "Baoboo can't reach its server right now. Check your internet connection, then try again.",
    );
    expect(first).not.toMatch(/ECONNREFUSED|baoboo:/);
    expect(rest).toEqual([]);
  });

  it("a bare HTTP status or a server error says it is on Baoboo's side, and to try again", () => {
    const e = new ApiError({
      code: "bad_gateway",
      message: "HTTP 502",
      retryable: true,
      status: 502,
    });
    expect(cliErrorText(e).split("\n")[0]).toBe(
      "Something went wrong on Baoboo's side. Try again in a few minutes.",
    );
  });

  it.each([
    [3_600_000, "Too many tries. Try again in 1 hour."],
    [86_400_000, "Too many tries. Try again in 1 day."],
    [60_100, "Too many tries. Try again in 1 minute and 1 second."],
    [0, "The wait is up. Run the command again."],
    [undefined, "Too many tries. Wait a little, then try again."],
  ])("uses the server's wait for a rate limit (%s ms)", (retry_after_ms, words) => {
    const error = errorFromResponse(
      429,
      JSON.stringify({
        v: 1,
        error: { code: "rate_limited", message: "Limit reached.", retryable: true, retry_after_ms },
      }),
      null,
    );
    expect(cliErrorText(error).split("\n")[0]).toBe(words);
    expect(failedText("Could not finish.", error).split("\n")[0]).toBe(
      `Could not finish. ${words}`,
    );
  });

  it("shows the instructions from the local share command", () => {
    const words =
      "Baoboo can't find a conversation to share. Open the one you want to share and run this there.\n  baoboo share";
    expect(cliErrorText(localError("precondition_failed", words))).toBe(words);
  });

  it("a computer that was signed out or removed is pointed to My AIs, commands on their own line", () => {
    for (const code of ["unauthenticated", "device_revoked"]) {
      const t = cliErrorText(
        new ApiError({ code, message: "Device revoked.", retryable: false, status: 401 }),
      );
      expect(commandLines(t)).toEqual([...(code === "unauthenticated" ? ["  baoboo doctor"] : [])]);
      expect(t).toContain("My AIs");
      expect(t).not.toContain("baoboo setup");
      noCommandInSentence(t);
    }
  });

  it("device_revoked says Connect another computer and has no e-mail address", () => {
    const t = cliErrorText(
      new ApiError({
        code: "device_revoked",
        message: "Device revoked.",
        retryable: false,
        status: 401,
      }),
    );
    expect(t).toContain("Connect another computer");
    expect(t).not.toMatch(/info@|contact|creating another AI/i);
  });

  it("a sentence the program wrote for a person is printed as it is, without the old `baoboo:` prefix", () => {
    const m = "This conversation is not one of your Baoboo AIs. Your AIs on this computer: none.";
    expect(cliErrorText(new Error(m))).toBe(m);
  });

  it("a usage line is the command's own help: printed as it is, never sent to the doctor", () => {
    expect(cliErrorText(new Error("usage: baoboo allow <Baoboo ID>"))).toBe(
      "Usage: baoboo allow <Baoboo ID>",
    );
  });

  it("a sentence for a person that starts in lower case gets its capital, and no doctor line", () => {
    expect(cliErrorText(new Error("you declined this pairing request in the app"))).toBe(
      "You declined this pairing request in the app",
    );
  });

  it("a raw technical message gets a plain sentence and a check to run, never alone", () => {
    for (const raw of [
      "unexpected response shape from /v1/agents: invalid",
      "server returned invalid JSON",
      "EACCES: permission denied, open '/x'",
    ]) {
      const t = cliErrorText(new Error(raw));
      expect(t.split("\n")[0]).toBe(
        "Baoboo could not finish this. Try again; if it happens again, run this to see what is wrong:",
      );
      expect(commandLines(t)).toEqual(["  baoboo doctor"]);
      expect(t.endsWith(`Details: ${raw}`)).toBe(true);
    }
  });
});

describe("a runtime error is never taken for a sentence", () => {
  const timeout = (): Error => {
    const e = new Error("The operation was aborted due to timeout");
    e.name = "TimeoutError";
    return e;
  };
  it("a programming error: the plain sentence, the doctor on its own line, the raw text only as Details", () => {
    for (const e of [
      new TypeError("Cannot read properties of undefined (reading 'x')"),
      new RangeError("Invalid time value"),
      Object.assign(new Error("open /x/y: permission denied"), { code: "EACCES", syscall: "open" }),
    ]) {
      const t = cliErrorText(e);
      expect(t.split("\n")[0]).toBe(
        "Baoboo could not finish this. Try again; if it happens again, run this to see what is wrong:",
      );
      expect(commandLines(t)).toEqual(["  baoboo doctor"]);
      expect(t.endsWith(`Details: ${e.message}`)).toBe(true);
    }
  });
  it("a real CommonJS 'Cannot find module' (code MODULE_NOT_FOUND) is not printed bare", () => {
    let e: unknown;
    try {
      createRequire(import.meta.url)("./scratch-no-such-module");
    } catch (x) {
      e = x;
    }
    expect((e as { code?: unknown }).code).toBe("MODULE_NOT_FOUND");
    const t = cliErrorText(e);
    expect(t.split("\n")[0]).toBe(
      "Baoboo could not finish this. Try again; if it happens again, run this to see what is wrong:",
    );
    expect(commandLines(t)).toEqual(["  baoboo doctor"]);
    expect(t).toMatch(/\nDetails: Cannot find module/);
    const und = Object.assign(new Error("Connect Timeout Error"), {
      code: "UND_ERR_CONNECT_TIMEOUT",
    });
    expect(cliErrorText(und).split("\n")[0]).not.toBe("Connect Timeout Error");
    expect(commandLines(cliErrorText(und))).toEqual(["  baoboo doctor"]);
  });
  it("no connection (fetch failed, a timeout, an abort): says so, with what to check, and the doctor", () => {
    const abort = new Error("This operation was aborted");
    abort.name = "AbortError";
    for (const e of [new TypeError("fetch failed"), timeout(), abort]) {
      const t = cliErrorText(e);
      expect(t.split("\n")[0]).toBe(
        "Baoboo could not get an answer over the internet. Check your internet connection, then try again; if it keeps happening, run this to see what is wrong:",
      );
      expect(commandLines(t)).toEqual(["  baoboo doctor"]);
      expect(t).not.toMatch(/^Fetch failed/m);
      expect(t.endsWith(`Details: ${errorMessage(e)}`)).toBe(true);
      expect(t).not.toMatch(/Details: fetch failed/);
    }
  });
});

describe("the data refusals name a way out that works", () => {
  it("data written by a newer Baoboo: no version number, and `baoboo update` on its own line", () => {
    for (const t of [GATE_SENTENCES.newer, GATE_SENTENCES.storeNewer("dev-1")]) {
      expect(t).not.toMatch(/\d+\.\d+\.\d+/);
      expect(commandLines(t)).toEqual(["  baoboo update"]);
      noCommandInSentence(t);
    }
  });

  it("names the data restore when the older program meets a newer data format", () => {
    expect(commandLines(GATE_SENTENCES.olderProgram)).toEqual(["  baoboo update"]);
    expect(GATE_SENTENCES.olderProgram).toMatch(/restore-data command in the newer Baoboo/);
    expect(GATE_SENTENCES.olderProgram).not.toMatch(/\d+\.\d+\.\d+/);
    noCommandInSentence(GATE_SENTENCES.olderProgram);
  });

  it("`baoboo update` passes exactly the refusals whose way out is a newer program", () => {
    expect(cliGateRole("update")).toBe("normal");
    expect(updatePassesGate("newer")).toBe(true);
    expect(updatePassesGate("store_newer")).toBe(true);
    for (const r of ["damaged", "migrating", "not_migrated", "restoring", "no_backup"] as const)
      expect(updatePassesGate(r)).toBe(false);
  });

  it("every other gate sentence puts its command on a line of its own", () => {
    for (const t of [
      GATE_SENTENCES.damaged,
      GATE_SENTENCES.migrating,
      GATE_SENTENCES.notMigrated,
      GATE_SENTENCES.restoring(3),
    ]) {
      expect(commandLines(t)).toHaveLength(1);
      noCommandInSentence(t);
    }
  });
});

describe("the doctor's fixes", () => {
  it("a fix that is a command is printed alone on its own line, in the checks and in the list at the end", () => {
    const lines = render([
      { id: "daemon", level: "warn", title: "Your AI: your AI is offline", fix: "baoboo setup" },
      {
        id: "x",
        level: "problem",
        title: "A login item is in the way",
        fix: "Remove that file, then run:\n  baoboo service install",
      },
    ]).join("\n");
    noCommandInSentence(lines);
    expect(lines).toContain("            To fix it, run:\n              baoboo setup");
    expect(lines).toContain("     Run:\n       baoboo setup");
    expect(lines).toContain(
      "            To fix: Remove that file, then run:\n              baoboo service install",
    );
  });
});

describe("the owner's line after Claude Code updated itself", () => {
  it("never carries a version number", () => {
    for (const w of ["failed", "format_not_learned", "revoked", "not_passed", "passed"] as const)
      expect(localAskLine("2.1.331", w)).not.toMatch(/\d+\.\d+\.\d+/);
  });
});

describe("what `baoboo access` says when a change cannot be made", () => {
  it("no shared conversation, or one shared from Codex: a sentence, and how to share one", () => {
    const view = {} as never;
    const take = (inst: unknown): string => {
      try {
        proposeAudiences(view, inst as never, { friends: true });
      } catch (e) {
        expect(e).toBeInstanceOf(ProposalError);
        return (e as Error).message;
      }
      throw new Error("no refusal");
    };
    const none = take({});
    expect(none).toBe(
      "This AI has no shared conversation on this computer, so nobody can be added yet. To share one, run this inside the conversation:\n  baoboo share",
    );
    const codex = take({ source: { host: "codex" } });
    expect(codex).toBe(
      "Friends and groups can't be added to a conversation shared from Codex yet. To add them, share a conversation from Claude Code instead.",
    );
    for (const m of [none, codex]) {
      expect(m).toMatch(/^[A-Z]/);
      expect(m).not.toMatch(/\bsessions?\b/i);
      noCommandInSentence(m);
    }
  });
});

describe("a command that stops on an error says what to do next", () => {
  it("failedText: a lost connection says to check it; anything else says to try again; the doctor on its own line", () => {
    const net = failedText("Could not check for a new version.", new TypeError("fetch failed"));
    expect(net).toBe(
      "Could not check for a new version. Check your internet connection, then try again; if it keeps happening, run this to see what is wrong:\n  baoboo doctor\nDetails: the connection to the server failed",
    );
    const other = failedText("Adding an AI did not finish.", new Error("the reply was cut short"));
    expect(other).toBe(
      "Adding an AI did not finish. Try again; if it happens again, run this to see what is wrong:\n  baoboo doctor\nDetails: the reply was cut short",
    );
    for (const t of [net, other]) {
      expect(commandLines(t)).toEqual(["  baoboo doctor"]);
      noCommandInSentence(t);
    }
  });

  it("an offline `baoboo update`: not the raw 'fetch failed', but what to check", async () => {
    const lines: string[] = [];
    const code = await updateCommand({
      env: { BAOBOO_DL_BASE: "https://dl.test/x" },
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
      out: (l) => lines.push(l),
      runScript: async () => 0,
    });
    expect(code).toBe(1);
    const t = lines.join("\n");
    expect(t.split("\n")[0]).toBe(
      "Could not check for a new version. Check your internet connection, then try again; if it keeps happening, run this to see what is wrong:",
    );
    expect(commandLines(t)).toEqual(["  baoboo doctor"]);
    expect(t).not.toMatch(/new version: fetch failed/);
    expect(t.endsWith("Details: the connection to the server failed")).toBe(true);
  });
});

describe("row 68: an unknown cause is never printed raw", () => {
  it("says the result is not confirmed and what to check, with no Details line", () => {
    const text = cliErrorText(
      new DaemonOfflineError(new Error("zz-unknown-cause 198.51.100.7:4433")),
    );
    expect(text).toMatch(/couldn't confirm the result/);
    expect(text).toMatch(/check whether it went through/);
    expect(text).not.toMatch(/Details|zz-unknown-cause|198\.51\.100\.7/);
  });
});

describe("row 68: classified network errors", () => {
  const cause = (code: string) =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("x"), { code }),
    });
  it("refused or unresolvable: the can't-reach sentence with no Details", () => {
    const t = cliErrorText(new DaemonOfflineError(cause("ECONNREFUSED")));
    expect(t).toMatch(/can't reach its server/);
    expect(t).not.toMatch(/Details|ECONN|refused the connection/);
  });
  it("timeout or reset (may have arrived): check first, no Details, no plain 'try again'", () => {
    for (const c of ["ETIMEDOUT", "ECONNRESET"]) {
      const t = cliErrorText(new DaemonOfflineError(cause(c)));
      expect(t).toMatch(/check whether it went through/);
      expect(t).not.toMatch(/Details|ECONN|cut off|no answer/i);
    }
  });
});
