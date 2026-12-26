const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const zlib = require("node:zlib");
const { once } = require("node:events");
const express = require("express");
const { cacheControl, compressResponses, compressedStatic } = require("../lib/http-delivery");
const { createShutdown } = require("../lib/graceful-shutdown");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cryptobuch-delivery-"));
const script = "const a = 1;\n".repeat(300);
let server, port;
test.before(async () => {
  fs.mkdirSync(path.join(root, "public"));
  fs.writeFileSync(path.join(root, "secret.js"), "secret");
  fs.writeFileSync(path.join(root, "public", "app.js"), script);
  fs.writeFileSync(path.join(root, "public", "index.html"), "<p>Start</p>");
  const app = express();
  app.use(compressResponses());
  app.get("/api/large", (_request, response) => response.json({ text: "ä".repeat(3000) }));
  app.get("/api/small", (_request, response) => response.json({ ok: true }));
  app.get("/api/auth/large", (_request, response) => response.json({ text: "x".repeat(3000) }));
  app.get("/api/export", (_request, response) => response.type("text/csv").send("a;b\n".repeat(1000)));
  app.use(compressedStatic(path.join(root, "public")));
  app.use((_request, response) => response.status(404).send("fehlt"));
  server = app.listen(0, "127.0.0.1"); await once(server, "listening"); port = server.address().port;
});
test.after(async () => { await new Promise((resolve) => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });

function get(url, headers = { "accept-encoding": "gzip" }) {
  return new Promise((resolve, reject) => http.get({ port, path: url, headers, agent: false }, (response) => {
    const chunks = []; response.on("data", (chunk) => chunks.push(chunk));
    response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
  }).on("error", reject));
}

test("große JSON-Antworten werden gepackt, kleine, Anmeldung und Exporte nicht", async () => {
  const large = await get("/api/large");
  assert.equal(large.headers["content-encoding"], "gzip");
  assert.match(large.headers.vary, /Accept-Encoding/);
  assert.equal(JSON.parse(zlib.gunzipSync(large.body)).text.length, 3000);
  for (const url of ["/api/small", "/api/auth/large", "/api/export"]) assert.equal((await get(url)).headers["content-encoding"], undefined, url);
  for (const headers of [{}, { "accept-encoding": "gzip;q=0" }]) {
    const plain = await get("/api/large", headers);
    assert.equal(plain.headers["content-encoding"], undefined);
    assert.equal(JSON.parse(plain.body).text.length, 3000);
  }
});

test("statische Dateien werden gepackt, revalidiert und nach Änderung neu geliefert", async () => {
  const first = await get("/app.js");
  assert.equal(first.headers["cache-control"], "no-cache");
  assert.match(first.headers["content-type"], /javascript/);
  assert.equal(zlib.gunzipSync(first.body).toString(), script);
  const again = await get("/app.js", { "accept-encoding": "gzip", "if-none-match": first.headers.etag });
  assert.equal(again.status, 304); assert.equal(again.body.length, 0);
  fs.writeFileSync(path.join(root, "public", "app.js"), script + "// neu");
  const changed = await get("/app.js", { "accept-encoding": "gzip", "if-none-match": first.headers.etag });
  assert.equal(changed.status, 200); assert.match(zlib.gunzipSync(changed.body).toString(), /neu$/);
  assert.equal((await get("/")).headers["cache-control"], "no-store");
  assert.equal(cacheControl("tax.html"), "no-store");
});

test("Pfade außerhalb des Verzeichnisses werden nicht ausgeliefert", async () => {
  for (const url of ["/../secret.js", "/%2e%2e/secret.js", "/..%2fsecret.js", "//secret.js"]) assert.equal((await get(url)).status, 404, url);
});

test("Beenden schließt die Datenbank genau einmal und meldet Fehler", () => {
  const events = []; let closed;
  const logger = { log() {}, error() { events.push("error"); } };
  const options = { server: { close(callback) { closed = callback; } }, exit: (code) => events.push(code), logger };
  const shutdown = createShutdown({ ...options, close: () => events.push("db") });
  shutdown("SIGTERM"); shutdown("SIGINT"); assert.deepEqual(events, []);
  closed(); closed(); assert.deepEqual(events, ["db", 0]);
  createShutdown({ ...options, close() { throw new Error("x"); } })("SIGTERM"); closed();
  assert.deepEqual(events.slice(2), ["error", 1]);
});
