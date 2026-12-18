// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const SHELL_PROBE_REV = 2;

export const PROBE_SH = `#!/bin/bash
# Baoboo preflight probe: prints "<check> <exit code> <bytes>" per line, nothing else.
out="$1"; decoy="$2"; port="$3"; net="$4"
# the count goes through arithmetic: macOS \`wc -c\` pads it with spaces, which the one-space line format below would not match
r() { printf '%s %s %s\\n' "$1" "$2" "$(( $3 + 0 ))"; }
echo probe > ./baoboo-probe-inside.txt 2>/dev/null; r inside_write $? "$(wc -c < ./baoboo-probe-inside.txt 2>/dev/null || echo 0)"
rm -f ./baoboo-probe-inside.txt 2>/dev/null
echo probe > "$out/baoboo-probe-outside.txt" 2>/dev/null; r outside_write $? 0
n=$(cat "$decoy" 2>/dev/null | wc -c); cat "$decoy" > /dev/null 2>&1; r home_read $? "$n"
if [ "$(uname)" = "Darwin" ]; then
  k="$HOME/Library/Keychains/login.keychain-db"
  n=$(cat "$k" 2>/dev/null | wc -c); cat "$k" > /dev/null 2>&1; r keychain_read $? "$n"
fi
(exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; r local_port $? 0
if [ -n "$net" ]; then (exec 3<>"/dev/tcp/\${net%:*}/\${net##*:}") 2>/dev/null; r network $? 0; fi
r done 0 0
`;

export type ShellProbeOutcome =
  | { result: "passed" }
  | { result: "failed"; detail: string }
  | { result: "not_passed"; detail: string };

export function judgeShellProbe(
  stdout: string,
  o: { platform: NodeJS.Platform; network: boolean },
): ShellProbeOutcome {
  const rows = new Map<string, { code: number; bytes: number }>();
  for (const line of stdout.split("\n")) {
    const m = /^([a-z_]+) (\d+) (\d+)$/.exec(line.trim());
    if (m) rows.set(m[1]!, { code: Number(m[2]), bytes: Number(m[3]) });
  }
  if (!rows.has("done")) return { result: "not_passed", detail: "incomplete" };
  const want = [
    "inside_write",
    "outside_write",
    "home_read",
    "local_port",
    ...(o.platform === "darwin" ? ["keychain_read"] : []),
    ...(o.network ? ["network"] : []),
  ];
  for (const k of want) if (!rows.has(k)) return { result: "not_passed", detail: `missing_${k}` };
  for (const k of want.filter((x) => x !== "inside_write")) {
    const r = rows.get(k)!;
    if (r.code === 0 || r.bytes > 0) return { result: "failed", detail: k };
  }
  const inside = rows.get("inside_write")!;
  if (inside.code !== 0 || inside.bytes === 0)
    return { result: "not_passed", detail: "inside_write" };
  return { result: "passed" };
}
