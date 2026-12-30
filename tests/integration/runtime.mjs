// Entorno de una sola ejecución. Nada de .env, servidores configurados ni perfiles persistentes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { login, register } from "../../src/lib/server/api.ts";
import { getAppContext } from "../../src/lib/server/context.ts";
import { route } from "../../src/lib/server/route.ts";

const root = new URL("../../", import.meta.url);
const v2 = new URL("src/app/api/v2/", root);
const routes = readdirSync(v2, { recursive: true }).map(f => f.replaceAll("\\", "/"))
  .filter(f => f.endsWith("/route.ts")).map(file => {
    const keys = [];
    const pattern = file.slice(0, -"/route.ts".length).replace(/\[(\w+)\]/g, (_, key) => {
      keys.push(key);
      return "([^/]+)";
    });
    return { file, keys, path: new RegExp("^/api/v2/" + pattern + "$") };
  }).sort((a, b) => a.keys.length - b.keys.length);

async function handle(request, path) {
  if (path === "/api/auth/register" || path === "/api/auth/login") {
    return route(path.endsWith("register") ? register : login)(request, { params: Promise.resolve({}) });
  }
  const match = routes.find(r => r.path.test(path));
  assert.ok(match, path);
  const values = path.match(match.path);
  const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(values[i + 1])]));
  const handler = await import(new URL(match.file, v2));
  return handler[request.method](request, { params: Promise.resolve(params) });
}

export async function launch() {
  const configured = Object.keys(process.env).some(k => /^(OPENREP_|PGHOST|PGDATABASE|DATABASE_URL|REDIS_URL|AUTH_SECRET)/i.test(k));
  assert.ok(!configured && !globalThis.__openrepDb && !globalThis.__openrepContext &&
    (!process.env.NODE_ENV || process.env.NODE_ENV === "test"), "Se requiere un proceso de prueba sin configuración de datos");
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
  assert.ok(chromium?.launch, "Se requiere Playwright con Chromium local. Consulta tests/integration/README.md");
  Object.assign(process.env, { NODE_ENV: "test", OPENREP_PGLITE_DIR: "memory", AUTH_SECRET: randomUUID() });
  const ctx = await getAppContext();
  const { db } = ctx;
  assert.equal(db.mode, "pglite");
  const time = "2026-12-03T17:05:00.000Z";
  ctx.now = () => new Date(time);
  const key = randomUUID();
  const errors = [], writes = [];
  let origin, browser;
  const server = createServer(async (req, res) => {
    try {
      if (req.headers["x-test-run"] !== key || "http://" + req.headers.host !== origin) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url, origin);
      assert.equal(url.origin, origin);
      const path = url.pathname;
      if (path === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        return res.end('<link rel="icon" href="data:,"><script type="module" src="/tests/integration/client.mjs"></script>');
      }
      if (path === "/tests/integration/client.mjs" || /^\/src\/lib\/(method(-client)?\/)?[\w.-]+\.ts$/.test(path)) {
        const source = readFileSync(new URL(path.slice(1), root), "utf8");
        res.writeHead(200, { "content-type": "text/javascript" });
        return res.end(path.endsWith(".ts") ? stripTypeScriptTypes(source) : source);
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString() || undefined;
      const request = new Request(url, { method: req.method, headers: req.headers, body });
      assert.equal(request.headers.get("X-OpenRep-Client"), "2");
      if (path.startsWith("/api/v2/")) {
        assert.ok(request.headers.get("cookie") && request.headers.get("X-OpenRep-User"));
      }
      const response = await handle(request, path);
      if (path.startsWith("/api/v2/") && req.method !== "GET") writes.push({ path, status: response.status });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch (error) {
      errors.push(error);
      res.destroy();
    }
  });
  async function close() {
    await browser?.close();
    server.closeAllConnections();
    server.close();
    await db.close();
  }
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
    browser = await chromium.launch({ args: ["--disable-background-networking", "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
    const enabled = value => db.query("UPDATE method_policy SET enabled=$1", [value]);
    async function account(t) {
      writes.length = 0;
      await enabled(true);
      const data = { email: randomUUID() + "@test.invalid", password: randomUUID() + "Ac9!", displayName: "Prueba" };
      let id;
      async function profile() {
        const context = await browser.newContext({ extraHTTPHeaders: { "X-Test-Run": key }, serviceWorkers: "block", timezoneId: "Europe/Madrid" });
        t.after(() => context.close());
        await context.route("**/*", route => {
          if (new URL(route.request().url()).origin === origin) return route.continue();
          errors.push(new Error("Destino fuera del banco"));
          return route.abort();
        });
        const response = await context.request.post(origin + "/api/auth/" + (id ? "login" : "register"),
          { data, headers: { "X-OpenRep-Client": "2" }, maxRedirects: 0 });
        assert.equal(response.status(), id ? 200 : 201);
        const { user } = await response.json();
        if (id) assert.equal(user.id, id);
        else {
          id = user.id;
          await db.query("INSERT INTO method_accounts(user_id,enabled,dedup_scope) VALUES($1,TRUE,$2)", [id, randomUUID()]);
        }
        await context.addInitScript(user => { window.user = user; }, user);
        return context;
      }
      const main = await profile();
      async function page(context = main) {
        const p = await context.newPage();
        p.on("pageerror", error => errors.push(error));
        p.setDefaultTimeout(5000);
        await p.clock.setFixedTime(new Date(time));
        assert.equal((await p.goto(origin)).status(), 200);
        await p.waitForFunction(() => window.ready);
        return p;
      }
      return { id, db, enabled, page, profile, writes };
    }
    return { account, close, errors };
  } catch (error) {
    await close();
    throw error;
  }
}
