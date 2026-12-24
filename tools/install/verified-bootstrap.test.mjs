// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BOOTSTRAP_VERIFIER_SHA256,
  configuredInstallCommand,
  developerTeamFromManifest,
  installCommand,
} from "./make-install-files.mjs";
import { rawPublicKey, signFile } from "../../apps/daemon/scripts/lib/release-sign.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const verify = fs.readFileSync(path.join(here, "verify-bootstrap.pl"));
const manifestKeys = JSON.parse(
  fs.readFileSync(path.join(root, "apps/daemon/packaging/release-keys.json"), "utf8"),
).keys;
const issuer = generateKeyPairSync("ed25519").privateKey;
const alternate = generateKeyPairSync("ed25519").privateKey;
const pub = rawPublicKey(issuer);
const site = "https://fixture.invalid/mac";
const inert = Buffer.from(
  "#!/bin/sh\n# baoboo-bootstrap-policy: developer-id-v1\nprintf '%s\\n' 'benign verified fixture'\n",
);
const other = Buffer.from(
  "#!/bin/sh\n# baoboo-bootstrap-policy: developer-id-v1\nprintf '%s\\n' 'different benign fixture'\n",
);
const code = fs.readFileSync(path.join(here, "install-macos.sh"), "utf8");
let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bootstrap-fixture-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function exe(name, body) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  return file;
}

function simulate(
  command,
  { verifier = verify, bootstrap = inert, signedBytes = inert, signer = issuer } = {},
) {
  const staticFiles = path.join(tmp, "artifact");
  fs.mkdirSync(staticFiles);
  fs.writeFileSync(path.join(staticFiles, "verify-bootstrap.pl"), verifier);
  fs.writeFileSync(path.join(staticFiles, "install-macos.sh"), bootstrap);
  fs.writeFileSync(
    path.join(staticFiles, "install-macos.sh.sig"),
    signFile("install-macos.sh", signedBytes, signer) + "\n",
  );
  const curl = exe(
    "fixture-curl",
    'while [ "$#" -gt 0 ]; do case "$1" in https://fixture.invalid/mac/*) name="${1##*/}" ;; -o) shift; /bin/cp "$FIXTURE/$name" "$1" ;; esac; shift; done\n',
  );
  expect(command.includes("/usr/bin/curl ")).toBe(true);
  return spawnSync("/bin/sh", ["-c", command.replace("/usr/bin/curl ", curl + " ")], {
    encoding: "utf8",
    cwd: tmp,
    env: { PATH: "/usr/bin:/bin", HOME: tmp, TMPDIR: tmp, FIXTURE: staticFiles },
  });
}

describe("verified bootstrap and current app provenance", () => {
  it("pins the exact verifier and release keys in the public install command", () => {
    const digest = createHash("sha256").update(verify).digest("hex");
    expect(digest).toBe(BOOTSTRAP_VERIFIER_SHA256);
    const official = installCommand();
    expect(official).toBe(installCommand("https://heybaoboo.com/mac", manifestKeys));
    expect(official).toBe(fs.readFileSync(path.join(here, "bootstrap-command.txt"), "utf8").trim());
    expect(configuredInstallCommand("curl https://example.test/mac/install-macos.sh")).toBe(
      installCommand("https://example.test/mac"),
    );
    expect(() => configuredInstallCommand("curl http://example.test/mac/install-macos.sh")).toThrow(
      "HTTPS",
    );
    expect(official.indexOf("/usr/bin/shasum")).toBeLessThan(official.indexOf("/usr/bin/perl"));
    expect(official.indexOf("/usr/bin/perl")).toBeLessThan(
      official.indexOf("/bin/sh install-macos.sh"),
    );
    expect(official).not.toMatch(/\|\s+(?:\/bin\/)?sh\b/);
    const publicReadme = path.join(root, "docs/public/README.md");
    const readme = fs.existsSync(publicReadme) ? publicReadme : path.join(root, "README.md");
    expect(fs.readFileSync(readme, "utf8")).toContain(official);
  });

  it("runs only the signed benign fixture after both real offline checks", () => {
    const result = simulate(installCommand(site, [pub]));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("benign verified fixture");
  });

  it.each([
    [
      "different verifier bytes",
      { verifier: Buffer.concat([verify, Buffer.from("\n# changed\n")]) },
    ],
    ["different bootstrap bytes", { bootstrap: other }],
    ["different fixture signer", { signer: alternate }],
  ])("does not run either fixture on %s", (_case, input) => {
    const result = simulate(installCommand(site, [pub]), input);
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("benign verified fixture");
    expect(result.stdout).not.toContain("different benign fixture");
    if (_case === "different verifier bytes")
      expect(result.stdout + result.stderr).toContain("FAILED");
    else {
      expect(result.stdout).toContain("verify-bootstrap.pl: OK");
      expect(result.stderr).toContain("could not verify the installer signature");
    }
  });

  it("refuses a correctly signed benign legacy fixture that lacks the current safety policy", () => {
    const legacy = Buffer.from("#!/bin/sh\nprintf '%s\n' 'benign legacy fixture'\n");
    const result = simulate(installCommand(site, [pub]), {
      bootstrap: legacy,
      signedBytes: legacy,
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("verify-bootstrap.pl: OK");
    expect(result.stdout).not.toContain("benign legacy fixture");
    expect(result.stderr).toContain("safety policy");
  });

  it("does not emit a runnable installer when release trust or an HTTPS location is absent", () => {
    for (const command of [
      installCommand(site, []),
      installCommand("http://fixture.invalid", [pub]),
    ]) {
      expect(command).toContain("setup is unavailable");
      expect(command).not.toContain(" /bin/sh install-macos.sh");
      expect(command).not.toContain("curl");
    }
  });

  it("expects a team only from a current-version release manifest signed by the existing trust source", () => {
    const signed = JSON.stringify({
      mode: "release",
      signing: { developer_id: true, identity: "Developer ID Application: Synthetic (TESTTEAM01)" },
    });
    const sig = signFile("manifest.json", Buffer.from(signed), issuer);
    expect(developerTeamFromManifest(signed, sig, [pub])).toBe("TESTTEAM01");
    expect(developerTeamFromManifest(signed, "", [pub])).toBe("");
    const alternateTeam = signed.replace("TESTTEAM01", "T1E2A3M4B5");
    expect(developerTeamFromManifest(alternateTeam, sig, [pub])).toBe("");
    expect(
      developerTeamFromManifest(
        alternateTeam,
        signFile("manifest.json", Buffer.from(alternateTeam), issuer),
        [pub],
      ),
    ).toBe("T1E2A3M4B5");
    expect(developerTeamFromManifest(signed, sig, [rawPublicKey(alternate)])).toBe("");
    const adhoc = JSON.stringify({
      mode: "release",
      signing: { developer_id: false, identity: "-" },
    });
    expect(
      developerTeamFromManifest(adhoc, signFile("manifest.json", Buffer.from(adhoc), issuer), [
        pub,
      ]),
    ).toBe("");
  });

  it("requires the exact Developer ID and bundle requirement on an existing macOS candidate", () => {
    const start = code.indexOf("\ndeveloper_requirement() {");
    const end = code.indexOf("\nunverified_app() {", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const onlyThisFunctionBlock = code.slice(start, end);
    expect(onlyThisFunctionBlock.match(/\/usr\/bin\/codesign/g)).toHaveLength(1);
    const signer = exe(
      "fixture-codesign",
      'printf \'%s\\n\' "$@" > "$RECORD"; [ "$DECISION" = expected ]\n',
    );
    const dummy = path.join(tmp, "local-fixture.app");
    const record = path.join(tmp, "proof");
    fs.mkdirSync(path.join(dummy, "Contents"), { recursive: true });
    const redirectedOnlyInTest = onlyThisFunctionBlock.replace("/usr/bin/codesign", signer);
    const invoke = (team, decision) =>
      spawnSync(
        "/bin/sh",
        ["-c", redirectedOnlyInTest + '\ntrusted_app_code "$1"', "fixture", dummy],
        {
          env: {
            PATH: "/usr/bin:/bin",
            DEVELOPER_TEAM: team,
            DECISION: decision,
            RECORD: record,
            BUNDLE_ID: "com.heybaoboo.desktop",
          },
          encoding: "utf8",
        },
      );
    expect(invoke("", "expected").status).not.toBe(0);
    expect(fs.existsSync(record)).toBe(false);
    expect(invoke("TESTTEAM01", "not-expected").status).not.toBe(0);
    expect(invoke("TESTTEAM01", "expected").status).toBe(0);
    const observed = fs.readFileSync(record, "utf8");
    if (process.platform === "darwin") {
      const requirement = observed.split("\n").find((arg) => arg.startsWith("=identifier"));
      const parsed = spawnSync("/usr/bin/csreq", ["-r", requirement], { encoding: "utf8" });
      expect(parsed.status, parsed.stdout + parsed.stderr).toBe(0);
    }
    for (const required of [
      "--verify",
      "--deep",
      "--strict",
      'identifier "com.heybaoboo.desktop"',
      "anchor apple generic",
      'certificate leaf[subject.OU] = "TESTTEAM01"',
      "certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
    ])
      expect(observed).toContain(required);
  });
});
