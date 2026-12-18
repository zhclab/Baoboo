// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

const tokens = (v) =>
  String(v ?? "")
    .split(/\s+/)
    .filter(Boolean);

export function tauriLeavesDirective(security, directive) {
  const d = security.dangerousDisableAssetCspModification;
  return d === true || (Array.isArray(d) && d.includes(directive));
}

export function cspProblems(security, webDir) {
  const problems = [];
  const csp = security.csp ?? {};
  const style = tokens(csp["style-src"]);
  if (style.includes("'unsafe-inline'") && !tauriLeavesDirective(security, "style-src"))
    problems.push(
      "style-src relies on 'unsafe-inline' but Tauri injects a nonce into it, which makes browsers ignore 'unsafe-inline': runtime-injected stylesheets (React Native Web) are blocked",
    );
  if (
    tauriLeavesDirective(security, "script-src") ||
    security.dangerousDisableAssetCspModification === true
  )
    problems.push("script-src must keep Tauri's nonce/hash injection");
  if (tokens(csp["script-src"]).includes("'unsafe-inline'"))
    problems.push("script-src must not allow 'unsafe-inline'");
  if (!webDir) return problems;

  const html = fs.readFileSync(path.join(webDir, "index.html"), "utf8");
  if (!/<style[^>]*id="expo-reset"/.test(html) || !/#root\s*{[^}]*height:\s*100%/.test(html))
    problems.push("index.html has no #root height:100% reset");
  if (!/html,\s*body\s*{[^}]*height:\s*100%/.test(html))
    problems.push("index.html has no html/body height:100% reset");
  const self = (dir) => tokens(csp[dir] ?? csp["default-src"]).includes("'self'");
  for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
    if (!/^\/(?!\/)/.test(m[1])) problems.push(`script ${m[1]} is not same-origin`);
    else if (!self("script-src")) problems.push("script-src does not allow 'self'");
    else if (!fs.existsSync(path.join(webDir, m[1]))) problems.push(`script ${m[1]} is missing`);
  }
  for (const m of html.matchAll(/<link[^>]*\shref="([^"]+)"/g))
    if (/^https?:/.test(m[1])) problems.push(`external link ${m[1]} is not allowed by the CSP`);
  return problems;
}
