// Komprimierte Auslieferung ohne zusätzliche Abhängigkeit.
//
// Statische Dateien werden einmal gepackt und bis zur nächsten Dateiänderung
// im Speicher gehalten. JSON-Antworten werden ab einer Mindestgröße gepackt;
// Anmeldung, CSV-Exporte und Backups bleiben unverändert.
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { promisify } = require("node:util");

const gzip = promisify(zlib.gzip);
const MIN_BYTES = 1400;
const COMPRESSIBLE_FILE = /\.(?:html|css|js|svg)$/i;

const acceptsGzip = (request) => Boolean(request.headers["accept-encoding"]) && request.acceptsEncodings("gzip") === "gzip";
/** Seiten bleiben ungespeichert; Skripte und Styles fragt der Browser nur noch auf Änderungen ab. */
const cacheControl = (file) => (/\.html$/i.test(file) ? "no-store" : "no-cache");

function compressResponses() {
  return (request, response, next) => {
    if (/^\/api\/auth(?:\/|$)/i.test(request.path)) return next();
    const send = response.send;
    response.send = function (body) {
      const type = String(this.get("Content-Type") || "");
      if (typeof body === "string" && Buffer.byteLength(body) >= MIN_BYTES && /^application\/(?:json|javascript)|^text\/javascript/.test(type) && !this.get("Content-Encoding")) {
        this.vary("Accept-Encoding");
        if (acceptsGzip(request) && !request.fresh) {
          this.set("Content-Encoding", "gzip");
          return send.call(this, zlib.gzipSync(body, { level: 5 }));
        }
      }
      return send.call(this, body);
    };
    next();
  };
}

/** Liefert gepackte Dateien aus `root`; alles andere übernimmt der nächste Handler. */
function compressedStatic(root) {
  const cache = new Map();
  async function load(file) {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) return null;
    const version = `${stat.size}-${stat.mtimeMs}`;
    let entry = cache.get(file);
    if (entry?.version !== version) {
      const content = fs.promises.readFile(file).then(async (raw) => ({
        body: await gzip(raw, { level: 9 }),
        etag: `W/"${crypto.createHash("sha256").update(raw).digest("base64url").slice(0, 27)}"`,
      }));
      entry = { version, content };
      cache.set(file, entry);
      content.catch(() => cache.delete(file));
    }
    return entry.content;
  }
  return async (request, response, next) => {
    if (!["GET", "HEAD"].includes(request.method) || request.headers.range || !acceptsGzip(request)) return next();
    // Nur einfache Dateinamen; damit kann der Pfad `root` nicht verlassen.
    const match = /^\/(?:([\w-]+)(\.[a-z]+)?)?$/i.exec(request.path);
    if (!match) return next();
    const name = match[1] ? match[1] + (match[2] || ".html") : "index.html";
    if (!COMPRESSIBLE_FILE.test(name)) return next();
    let asset;
    try { asset = await load(path.join(root, name)); } catch { return next(); }
    if (!asset) return next();
    response.set({ "Cache-Control": cacheControl(name), "Content-Encoding": "gzip", ETag: asset.etag });
    response.vary("Accept-Encoding");
    response.type(path.extname(name)).send(asset.body);
  };
}

module.exports = { cacheControl, compressResponses, compressedStatic };
