import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import type { IncomingMessage, ServerResponse } from "node:http";

type ApiIndexModule = {
  handleApiRequest: (req: Request) => Promise<Response>;
};

function vercelApiDevPlugin(): Plugin {
  return {
    name: "vercel-api-dev-bridge",
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next) => {
        const rawUrl = req.url || "/";
        if (!rawUrl.startsWith("/api/")) {
          return next();
        }
        try {
          const mod = (await server.ssrLoadModule("/api/index.ts")) as ApiIndexModule;
          const method = (req.method || "GET").toUpperCase();
          const chunks: Buffer[] = [];
          if (method !== "GET" && method !== "HEAD") {
            await new Promise<void>((resolve, reject) => {
              req.on("data", (c: Buffer) => chunks.push(c));
              req.on("end", () => resolve());
              req.on("error", reject);
            });
          }
          const host = req.headers.host || "localhost:5174";
          const webReq = new Request(`http://${host}${rawUrl}`, {
            method,
            headers: req.headers as Record<string, string>,
            body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
          });
          const webRes = await mod.handleApiRequest(webReq);
          res.statusCode = webRes.status;
          webRes.headers.forEach((value, key) => {
            res.setHeader(key, value);
          });
          const buf = Buffer.from(await webRes.arrayBuffer());
          res.end(buf);
        } catch (err) {
          console.error("API dev middleware error:", err);
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ detail: "本地 API 執行錯誤。" }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), vercelApiDevPlugin()],
});
