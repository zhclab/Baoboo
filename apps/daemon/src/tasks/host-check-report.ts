// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  HOST_CHECK_LIMITS,
  HOST_CHECK_ROUTE,
  HostCheckReportSchema,
  HostKindNameSchema,
  type HostCheckReport,
  type HostCheckReportInput,
} from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { ApiError } from "../api/errors.js";
import type { Store } from "../core/store.js";
import { nullLogger, type Logger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";

export const hostCheckSentKey = (host: string, version: string): string =>
  `host_check_sent:${host}:${version}`;

export interface SelfTestOutcome {
  host: string;
  version: string;
  result: "passed" | "failed" | "not_passed";
  detail: string | null;
  new_kinds: readonly string[];
  revocations?: { known: boolean; versions?: readonly string[] };
  revocationsAsOf?: string | null;
}

export const SELF_TEST_FORMAT_NOT_LEARNED = "format_not_learned";
export const UNRECOGNISED_DETAIL = "unrecognised_detail";

const DETAIL_CODE = /^[a-z][a-z0-9_.:-]*$/;

export function fromSelfTest(o: SelfTestOutcome): HostCheckReportInput {
  const result =
    o.result === "not_passed"
      ? o.detail === SELF_TEST_FORMAT_NOT_LEARNED
        ? "format_not_learned"
        : "could_not_run"
      : o.result;
  let detail: string | null = null;
  if (result === "failed" || result === "could_not_run") {
    const d = (o.detail ?? "").slice(0, HOST_CHECK_LIMITS.maxDetailLength);
    detail = DETAIL_CODE.test(d) ? d : UNRECOGNISED_DETAIL;
  }
  const kinds = [...new Set(o.new_kinds)].filter((k) => HostKindNameSchema.safeParse(k).success);
  return {
    host: o.host,
    version: o.version,
    result,
    detail,
    new_kinds: kinds.slice(0, HOST_CHECK_LIMITS.maxNewKinds),
    revocations_known: o.revocations ? o.revocations.known : null,
    revocations_as_of: o.revocationsAsOf ?? null,
  };
}

export type HostCheckSendResult = "sent" | "already_sent" | "invalid" | "not_taken" | "failed";

export interface HostCheckReporterOptions {
  api: Pick<ApiClient, "request">;
  store: Pick<Store, "getKv" | "setKv">;
  log?: Logger;
}

const fingerprint = (r: HostCheckReport): string =>
  JSON.stringify([
    r.result,
    r.detail,
    [...r.new_kinds].sort(),
    r.revocations_known,
    r.revocations_as_of,
  ]);

export class HostCheckReporter {
  private readonly log: Logger;
  constructor(private readonly o: HostCheckReporterOptions) {
    this.log = o.log ?? nullLogger;
  }

  async report(input: HostCheckReportInput): Promise<HostCheckSendResult> {
    const parsed = HostCheckReportSchema.safeParse(input);
    if (!parsed.success) {
      this.log.warn("host check not reported: the report is not valid", {
        issues: parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", "),
      });
      return "invalid";
    }
    const body = { ...parsed.data, new_kinds: [...parsed.data.new_kinds].sort() };
    const key = hostCheckSentKey(body.host, body.version);
    const fp = fingerprint(body);
    if (this.o.store.getKv(key) === fp) return "already_sent";
    try {
      await this.o.api.request("PUT", HOST_CHECK_ROUTE, { body, maxRetries: 1 });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return "not_taken";
      this.log.warn("host check not reported", { error: errorMessage(e) });
      return "failed";
    }
    this.o.store.setKv(key, fp);
    return "sent";
  }
}
