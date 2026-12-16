import { createServer } from "node:http";
import { HttpError, ipOf, limit, send, trustProxyFrom } from "./http.ts";
import { pruneThemeDrafts, route } from "./routes.ts";

/**
 * Moonwave's own server: the track messenger (friend codes, no accounts), the theme workshop and a pseudonymous
 * count of running apps. JSON over HTTP behind Caddy (TLS); data in SQLite under DATA_DIR.
 */
const PORT = Number(process.env.PORT ?? 8080);
// X-Forwarded-For decides the rate-limit bucket (5 registrations an hour, 300 req/min, …). Behind Caddy in
// docker-compose (where port 8080 is `expose`-only and Caddy overwrites untrusted X-Forwarded-For by default),
// TRUST_PROXY must be "1" so all users do not share Caddy's single container IP bucket. When the API is run directly
// (`node src/main.ts`) or behind a proxy that forwards client headers untouched, the default stays off ("0") so a
// direct caller cannot pick its own bucket via X-Forwarded-For.
const TRUST_PROXY = trustProxyFrom(process.env.TRUST_PROXY);

const server = createServer(async (req, res) => {
  const ip = ipOf(req, TRUST_PROXY);
  try {
    limit(`ip:${ip}`, 300, 60_000);
    await route({ req, res, ip });
  } catch (e) {
    if (res.headersSent) return void res.destroy();
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(new Date().toISOString(), req.method, req.url, e);
    send(res, 500, { error: "server error" });
  }
});

server.requestTimeout = 60_000;
server.headersTimeout = 15_000;
void pruneThemeDrafts().catch((e: unknown) => console.error("theme draft cleanup:", e));
server.listen(PORT, () => console.log(`Moonwave api on :${PORT}`));

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => server.close(() => process.exit(0)));
