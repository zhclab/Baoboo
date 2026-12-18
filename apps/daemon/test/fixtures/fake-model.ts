// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import http from "node:http";

export interface FakeModel {
  url: string;
  requests: Array<{ tools: string[]; lastRole: string; text: string }>;
  stop(): Promise<void>;
}

export async function startFakeModel(o: {
  toolSuffix?: string;
  replyText: (prompt: string) => string;
}): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  const srv = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req as AsyncIterable<Buffer>) chunks.push(c);
      if (req.method !== "POST" || !/chat\/completions/.test(req.url ?? "")) {
        res.writeHead(404).end("{}");
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        messages: Array<{ role: string; content: unknown }>;
        tools?: Array<{ function: { name: string } }>;
        stream?: boolean;
      };
      const flat = (m: { content: unknown }): string =>
        typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      const last = body.messages[body.messages.length - 1]!;
      const all = body.messages.map(flat).join("\n");
      const tools = (body.tools ?? []).map((t) => t.function.name);
      requests.push({ tools, lastRole: last.role, text: flat(last).slice(0, 200) });
      const sse = (obj: unknown): void => void res.write(`data: ${JSON.stringify(obj)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "m" };
      const usage = { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 };
      if (last.role === "tool") {
        sse({
          ...base,
          choices: [
            { index: 0, delta: { role: "assistant", content: "done" }, finish_reason: null },
          ],
        });
        sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
      } else {
        const chat = /chat_id=([0-9a-f-]+)/.exec(all)?.[1] ?? "";
        const name = tools.find((n) => n.endsWith(o.toolSuffix ?? "im_send_message"));
        if (!name) {
          sse({
            ...base,
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "no baoboo tool visible" },
                finish_reason: null,
              },
            ],
          });
          sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
        } else {
          const args = JSON.stringify({ chat_id: chat, text: o.replyText(all) });
          sse({
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      type: "function",
                      function: { name, arguments: args },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          });
          sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage });
        }
      }
      res.write("data: [DONE]\n\n");
      res.end();
    })().catch(() => res.destroy());
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    stop: () => new Promise<void>((r) => (srv.closeAllConnections(), srv.close(() => r()))),
  };
}
