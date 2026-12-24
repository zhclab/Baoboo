// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ApiError, errorFromResponse, serverSays } from "../src/api/errors.js";
import { checkPairing } from "../src/commands/doctor.js";

describe("serverSays", () => {
  it("Baoboo's own error format counts; a code made up from a bare status does not", () => {
    const real = errorFromResponse(
      404,
      JSON.stringify({ v: 1, error: { code: "not_found", message: "no", retryable: false } }),
      null,
    );
    const page = errorFromResponse(404, "<html>Not Found</html>", null);
    expect(real.fromServer).toBe(true);
    expect(page.fromServer).toBe(false);
    expect(page.code).toBe("not_found");
    expect(serverSays(real, "not_found")).toBe(true);
    expect(serverSays(page, "not_found")).toBe(false);
    expect(serverSays(errorFromResponse(401, "", null), "unauthenticated")).toBe(false);
    expect(serverSays(real, "lease_expired", "not_found")).toBe(true);
    expect(serverSays(real, "forbidden")).toBe(false);
    expect(serverSays(new Error("x"), "not_found")).toBe(false);
  });

  it("baoboo doctor: a proxy's 404 is 'could not confirm', never 'the server no longer accepts this computer'", async () => {
    const agent = {
      handle: "11112222",
      actor_id: "a",
      device_id: "d",
      driver: "claude-code",
      wake: [],
      file_roots: [],
    };
    const run = (e: unknown) =>
      checkPairing(
        {
          authenticate: async () => {
            throw e;
          },
          daemonRunning: () => true,
          serviceInstalled: () => undefined,
        } as never,
        { agents: [agent] } as never,
        true,
      );
    const page = (await run(errorFromResponse(404, "<html>Not Found</html>", null))).find(
      (c) => c.id === "pairing",
    )!;
    expect(page).toMatchObject({ level: "warn" });
    expect(page.title).toMatch(/could not confirm the connection/);
    const real = (
      await run(
        errorFromResponse(
          404,
          JSON.stringify({
            v: 1,
            error: { code: "not_found", message: "Device not found.", retryable: false },
          }),
          null,
        ),
      )
    ).find((c) => c.id === "pairing")!;
    expect(real).toMatchObject({ level: "problem" });
    void ApiError;
  });
});
