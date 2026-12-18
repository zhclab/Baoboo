// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

export const MILESTONES = [
  ["main_start", (r) => r.timeline?.main_start],
  ["setup_begin", (r) => r.timeline?.setup_begin],
  ["sidecar_spawn_requested", (r) => r.timeline?.sidecar_spawn_requested],
  ["window_built", (r) => r.timeline?.window_built],
  ["tray_built", (r) => r.timeline?.tray_built],
  ["page_load_started", (r) => r.timeline?.page_load_started],
  ["page_load_finished", (r) => r.timeline?.page_load_finished],
  ["html_dom_content_loaded", (r) => r.page?.nav?.dom_content_loaded],
  ["first_paint", (r) => r.page?.paint?.["first-paint"]],
  ["first_contentful_paint", (r) => r.page?.paint?.["first-contentful-paint"]],
  ["first_text", (r) => r.page?.first_text],
  ["sidecar_ready", (r) => r.timeline?.sidecar_ready],
];

export function pageOf(report, marker = "BAOBOO_SMOKE::") {
  const title = typeof report?.title === "string" ? report.title : "";
  if (!title.startsWith(marker)) return null;
  try {
    return JSON.parse(title.slice(marker.length));
  } catch {
    return null;
  }
}

export function startupTimes(report, spawnedAt) {
  const r = { timeline: report?.timeline ?? {}, page: pageOf(report) };
  const out = {};
  for (const [name, pick] of MILESTONES) {
    const t = pick(r);
    out[name] = typeof t === "number" && t > 0 ? Math.round(t - spawnedAt) : null;
  }
  return out;
}

export function startupProblems(times, { maxFirstPaintMs }) {
  const problems = [];
  const fcp = times.first_contentful_paint;
  if (fcp === null || fcp === undefined)
    problems.push("the page never reported a first contentful paint");
  else if (fcp > maxFirstPaintMs)
    problems.push(`first contentful paint after ${fcp} ms (budget ${maxFirstPaintMs} ms)`);
  return problems;
}
