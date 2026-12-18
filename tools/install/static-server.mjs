// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console, URL */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";

const [rootFile, keyFile, certFile] = process.argv.slice(2);
const handler = (req, res) => {
  const docroot = fs.readFileSync(rootFile, "utf8").trim();
  const p = path.join(docroot, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (p.startsWith(docroot + path.sep) && fs.existsSync(`${p}.redirect`))
    return res.writeHead(302, { Location: fs.readFileSync(`${p}.redirect`, "utf8").trim() }).end();
  if (!p.startsWith(docroot + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile())
    return res.writeHead(404).end();
  res.writeHead(200).end(fs.readFileSync(p));
};
const server = keyFile
  ? https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, handler)
  : http.createServer(handler);
server.listen(0, "127.0.0.1", () => console.log(`port ${server.address().port}`));
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
