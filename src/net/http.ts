// Desktop only: serves a SyncServer over HTTP.
import type { Server } from "node:http";
import { CHUNK_BYTES, STATUS } from "./protocol.ts";
import type { SyncServer } from "./server.ts";

/** Tailscale addresses are in 100.64.0.0/10. */
export function isTailscaleIp(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

export function tailscaleIp(): string | undefined {
  const os = require("os") as typeof import("node:os");
  return Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i?.family === "IPv4" && isTailscaleIp(i.address))?.address;
}

export async function listen(sync: SyncServer, host: string, port: number): Promise<Server> {
  const http = require("http") as typeof import("node:http");
  const server = http.createServer((req, res) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    req.on("data", (chunk: Uint8Array) => {
      size += chunk.length;
      if (size > CHUNK_BYTES) req.destroy();
      else chunks.push(chunk);
    });
    req.on("error", () => res.destroy());
    req.on("end", async () => {
      if (req.method !== "POST" || size > CHUNK_BYTES) {
        res.writeHead(STATUS.notFound).end();
        return;
      }
      const reply = await sync.handle({
        url: req.url ?? "/",
        token: req.headers.authorization?.replace(/^Bearer /, ""),
        session: req.headers["x-seenc-session"] as string | undefined,
        body: new Uint8Array(Buffer.concat(chunks)),
      });
      res.writeHead(reply.status, { "Content-Type": "application/octet-stream" });
      res.end(reply.body);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  return server;
}
