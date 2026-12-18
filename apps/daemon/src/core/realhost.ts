// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export {
  REALHOST_VAR,
  checkMeasuringFolder,
  type MeasuringFolder,
  type MeasuringFolderContext,
} from "./host-guard.js";
import { isUsageLimitText } from "../status/host-failure.js";

export interface RealHostProbe {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export function classifyProbe(p: RealHostProbe): string | undefined {
  let j: { is_error?: boolean; result?: string } | undefined;
  try {
    j = JSON.parse(p.stdout.trim().split("\n").pop() ?? "") as typeof j;
  } catch {
    j = undefined;
  }
  const text =
    typeof j?.result === "string" ? j.result : `${p.stdout}\n${p.stderr}\n${p.error ?? ""}`;
  if (p.status === 0 && !p.error && j && j.is_error === false) return undefined;
  const line = (is: (l: string) => boolean) =>
    (text.split("\n").find((l) => is(l)) ?? "").trim().slice(0, 160);
  const signedOut =
    /not logged in|please run \/login|invalid api key|oauth token (has )?expired|token .*revoked|authentication_error/i;
  if (signedOut.test(text))
    return `the test login is signed out (host said: ${line((l) => signedOut.test(l))})`;
  const limit =
    /usage limit|limit reached|rate[_ ]limit|out of (extra )?usage|credit balance is too low|weekly limit/i;
  const atLimit = (l: string) => limit.test(l) || isUsageLimitText(l);
  if (atLimit(text))
    return `the measuring account is at its usage limit (host said: ${line(atLimit)})`;
  if (p.error) return `the host could not be started: ${p.error.slice(0, 160)}`;
  if (p.status !== 0 || !j || j.is_error)
    return `the host check failed (exit ${p.status}): ${(j?.result ?? text.trim().split("\n")[0] ?? "").slice(0, 160)}`;
  return undefined;
}
