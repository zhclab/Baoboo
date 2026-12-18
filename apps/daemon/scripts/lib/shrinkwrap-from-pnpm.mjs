// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { parseAllDocuments } from "yaml";

const baseVersion = (v) => v.replace(/\(.*$/, "");
const REGISTRY = "https://registry.npmjs.org";

export function lockDocument(text, importer) {
  const docs = parseAllDocuments(text).map((d) => d.toJS());
  const doc = docs.find((d) => d?.importers?.[importer]);
  if (!doc) throw new Error(`pnpm-lock.yaml: no importer ${importer}`);
  if (String(doc.lockfileVersion) !== "9.0")
    throw new Error(`pnpm-lock.yaml: lockfileVersion ${doc.lockfileVersion}, this reads 9.0`);
  return doc;
}

const registryUrl = (name, version) =>
  `${REGISTRY}/${name}/-/${name.split("/").pop()}-${version}.tgz`;

export function shrinkwrapFromPnpm({ lockText, importer, names, root }) {
  const lock = lockDocument(lockText, importer);
  const imp = lock.importers?.[importer];
  if (!imp) throw new Error(`pnpm-lock.yaml: no importer ${importer}`);
  const meta = (name, ver) => {
    const m = lock.packages?.[`${name}@${baseVersion(ver)}`];
    if (!m) throw new Error(`pnpm-lock.yaml: no package ${name}@${baseVersion(ver)}`);
    return m;
  };
  const snap = (name, ver) => lock.snapshots?.[`${name}@${ver}`] ?? {};
  const edgesOf = (name, ver) => {
    const m = meta(name, ver);
    const s = snap(name, ver);
    const optPeer = (n) =>
      m.peerDependencies?.[n] !== undefined && m.peerDependenciesMeta?.[n]?.optional === true;
    const e = {};
    for (const [n, v] of Object.entries(s.dependencies ?? {}))
      e[n] = { ver: v, kind: m.peerDependencies?.[n] !== undefined ? "peer" : "prod" };
    for (const [n, v] of Object.entries(s.optionalDependencies ?? {}))
      if (!optPeer(n)) e[n] = { ver: v, kind: "optional" };
    return e;
  };

  const nodes = new Map([["", { name: root.name, ver: root.version, root: true }]]);
  const rootEdges = {};
  for (const n of names) {
    const d = imp.dependencies?.[n] ?? imp.optionalDependencies?.[n];
    if (!d) throw new Error(`pnpm-lock.yaml: ${importer} has no dependency ${n}`);
    if (String(d.version).startsWith("link:")) throw new Error(`${n} is a workspace link`);
    rootEdges[n] = { ver: d.version, kind: "prod" };
  }
  const childLoc = (parent, name) =>
    parent ? `${parent}/node_modules/${name}` : `node_modules/${name}`;
  const parentOf = (loc) => {
    const i = loc.lastIndexOf("/node_modules/");
    return i < 0 ? "" : loc.slice(0, i);
  };
  const resolveFrom = (loc, name) => {
    for (let at = loc; ; at = parentOf(at)) {
      const n = nodes.get(childLoc(at, name));
      if (n) return childLoc(at, name);
      if (at === "") return undefined;
    }
  };
  const kinds = new Map();
  const queue = [["", rootEdges]];
  while (queue.length) {
    const [loc, edges] = queue.shift();
    for (const [name, { ver, kind }] of Object.entries(edges).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const found = resolveFrom(loc, name);
      if (found && nodes.get(found).ver === ver) {
        kinds.get(found).add(kind);
        continue;
      }
      let place = loc;
      for (let at = loc; ;) {
        const here = nodes.get(childLoc(at, name));
        if (here) break;
        place = at;
        if (at === "") break;
        at = parentOf(at);
      }
      const where = childLoc(place, name);
      nodes.set(where, { name, ver });
      kinds.set(where, new Set([kind]));
      queue.push([where, edgesOf(name, ver)]);
    }
  }

  for (const [loc, n] of nodes) {
    const edges = n.root ? rootEdges : edgesOf(n.name, n.ver);
    for (const [name, { ver }] of Object.entries(edges)) {
      const r = resolveFrom(loc, name);
      if (!r || nodes.get(r).ver !== ver)
        throw new Error(
          `shrinkwrap: ${loc || "the package"} would load ${name} ${r ? nodes.get(r).ver : "(missing)"}, the lock says ${ver}`,
        );
    }
  }

  const packages = {
    "": {
      name: root.name,
      version: root.version,
      dependencies: Object.fromEntries(names.map((n) => [n, baseVersion(rootEdges[n].ver)])),
    },
  };
  for (const [loc, n] of [...nodes].filter(([l]) => l).sort(([a], [b]) => a.localeCompare(b))) {
    const m = meta(n.name, n.ver);
    const v = baseVersion(n.ver);
    const e = edgesOf(n.name, n.ver);
    const pick = (k) => {
      const o = Object.fromEntries(
        Object.entries(e)
          .filter(([, x]) => x.kind === k)
          .map(([d, x]) => [d, baseVersion(x.ver)]),
      );
      return Object.keys(o).length ? o : undefined;
    };
    const k = kinds.get(loc);
    const entry = {
      version: v,
      resolved: m.resolution?.tarball ?? registryUrl(n.name, v),
      integrity: m.resolution?.integrity,
      dependencies: pick("prod"),
      optionalDependencies: pick("optional"),
      peerDependencies: pick("peer"),
      optional: !k.has("prod") && !k.has("peer") ? true : undefined,
      os: m.os,
      cpu: m.cpu,
      engines: m.engines,
    };
    if (!entry.integrity) throw new Error(`pnpm-lock.yaml: no integrity for ${n.name}@${v}`);
    packages[loc] = Object.fromEntries(Object.entries(entry).filter(([, x]) => x !== undefined));
  }
  return {
    shrinkwrap: {
      name: root.name,
      version: root.version,
      lockfileVersion: 3,
      requires: true,
      packages,
    },
    versions: packages[""].dependencies,
  };
}
