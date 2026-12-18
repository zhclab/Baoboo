// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export const MARKER = "BAOBOO_SMOKE::";
export const SIGNED_IN_TEXT = "Welcome to Baoboo";
export const SIGN_IN_TEXT = ["Continue with Google", "Continue with GitHub"];

export function evaluateSmoke(report, { expectAgents } = {}) {
  const problems = [];
  const title = typeof report?.title === "string" ? report.title : "";
  let page = null;
  if (title.startsWith(MARKER)) {
    try {
      page = JSON.parse(title.slice(MARKER.length));
    } catch {
      page = null;
    }
  }
  if (!page) problems.push("the window never reported its page state");
  else {
    const text = String(page.text ?? "");
    if (!text.includes(SIGNED_IN_TEXT))
      for (const needle of SIGN_IN_TEXT)
        if (!text.includes(needle)) problems.push(`sign-in screen text missing: "${needle}"`);
    problems.push(...layoutProblems(page));
  }
  const st = report?.sidecar_status;
  if (!st || typeof st !== "object") problems.push("the sidecar never answered `status`");
  else {
    if (typeof st.version !== "string") problems.push("sidecar status has no version");
    if (!["online", "offline", "paused", "unpaired"].includes(st.state))
      problems.push(`sidecar status has an unexpected state: ${String(st.state)}`);
    if (expectAgents !== undefined && st.agents?.length !== expectAgents)
      problems.push(`expected ${expectAgents} paired agent(s), saw ${st.agents?.length}`);
  }
  return problems;
}

export function layoutProblems(page) {
  const problems = [];
  const [ww, wh] = Array.isArray(page.window) ? page.window : [0, 0];
  const [rw, rh] = Array.isArray(page.root) ? page.root : [0, 0];
  if (!(ww > 0 && wh > 0)) problems.push("the window reported no size");
  else if (rw < ww * 0.98 || rh < wh * 0.98)
    problems.push(`#root is ${rw}x${rh} in a ${ww}x${wh} window: layout does not fill it`);
  const violations = (page.violations ?? []).filter((v) => !/^script-src eval @__common-/.test(v));
  if (violations.length) problems.push(`CSP violations: ${violations.join("; ")}`);
  if (page.brokenImages > 0) problems.push(`${page.brokenImages} image(s) failed to load`);
  return problems;
}
