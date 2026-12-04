// Mini-couche HTTP : routeur, parsing JSON borné, fichiers statiques sûrs,
// en-têtes de sécurité systématiques.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

export class Request {
  constructor(req, params) {
    this.req = req;
    this.method = req.method;
    this.url = new URL(req.url, 'http://localhost');
    this.path = this.url.pathname;
    this.query = this.url.searchParams;
    this.params = params || {};
    this.headers = req.headers;
    this.ip = req.socket.remoteAddress || '';
    this._body = null;
  }

  async json(maxBytes = 100_000) {
    if (this._body) return this._body;
    const chunks = [];
    let size = 0;
    for await (const chunk of this.req) {
      size += chunk.length;
      if (size > maxBytes) throw Object.assign(new Error('Corps trop grand'), { status: 413 });
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    this._body = text ? JSON.parse(text) : {};
    return this._body;
  }
}

export class Response {
  constructor() {
    this.status = 200;
    this.headers = {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    };
    this.body = null;
  }

  json(data, status = 200) {
    this.status = status;
    this.headers['Content-Type'] = 'application/json; charset=utf-8';
    this.body = JSON.stringify(data);
    return this;
  }

  text(data, status = 200, type = 'text/plain; charset=utf-8') {
    this.status = status;
    this.headers['Content-Type'] = type;
    this.body = data;
    return this;
  }

  redirect(location, status = 302) {
    this.status = status;
    this.headers['Location'] = location;
    this.body = '';
    return this;
  }
}

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const keys = [];
    const regex = new RegExp('^' + pattern.replace(/:[^/]+/g, (m) => {
      keys.push(m.slice(1));
      return '([^/]+)';
    }) + '$');
    this.routes.push({ method, regex, keys, handler });
  }

  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  delete(p, h) { this.add('DELETE', p, h); }

  async handle(req, res, context) {
    const request = new Request(req);
    if (context?.isSecure) {
      // HSTS : force le HTTPS pour les futures connexions (si servi en TLS)
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    try {
      for (const route of this.routes) {
        if (route.method !== req.method) continue;
        const m = route.regex.exec(request.path);
        if (!m) continue;
        const params = {};
        route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        const response = await route.handler(request, context, params);
        return this._send(req, res, response);
      }
      return this._send(req, res, new Response().json({ error: 'Not found' }, 404));
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) context?.logger?.error('Erreur serveur web', { err: err.message, path: request.path });
      return this._send(req, res, new Response().json({ error: status >= 500 ? 'Erreur interne' : err.message }, status));
    }
  }

  _send(req, res, response) {
    let body = response.body == null ? '' : response.body;
    const headers = { ...response.headers };

    // Compression gzip des réponses texte volumineuses
    const type = headers['Content-Type'] || '';
    const compressible = typeof body !== 'string' || /^(text\/|application\/json|image\/svg)/.test(type);
    const acceptGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptGzip && compressible && body.length > 1024) {
      body = zlib.gzipSync(body);
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
    }

    headers['Content-Length'] = body.length;
    res.writeHead(response.status, headers);
    res.end(body);
  }
}

/** Sert un fichier statique : d'abord depuis les assets embarqués (mode .exe),
 *  sinon depuis le disque (mode source), avec protection contre les chemins
 *  sortants et support ETag / 304 If-None-Match. */
export function serveStatic(root, filePath, req = null, assets = null) {
  const normalized = filePath === '/' ? '/index.html' : filePath;
  if (assets && Object.prototype.hasOwnProperty.call(assets, normalized)) {
    return assetResponse(normalized, assets[normalized], req);
  }
  const resolved = path.resolve(root, '.' + filePath);
  if (!resolved.startsWith(path.resolve(root) + path.sep) && resolved !== path.resolve(root)) {
    return new Response().json({ error: 'Forbidden' }, 403);
  }
  let file = resolved;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(resolved, 'index.html');
  }
  if (!fs.existsSync(file)) return new Response().json({ error: 'Not found' }, 404);
  const ext = path.extname(file).toLowerCase();
  return assetResponse('/' + path.basename(file), fs.readFileSync(file), req, ext);
}

function assetResponse(name, data, req, extOverride = null) {
  const ext = extOverride || path.extname(name).toLowerCase();
  const etag = `"${createHash('sha1').update(data).digest('hex')}"`;
  const cacheControl = ext === '.html' ? 'no-store' : 'public, max-age=300';
  if (req && req.headers['if-none-match'] === etag) {
    const r = new Response();
    r.status = 304;
    r.headers['ETag'] = etag;
    r.headers['Cache-Control'] = cacheControl;
    return r;
  }
  const response = new Response();
  response.headers['Content-Type'] = MIME[ext] || 'application/octet-stream';
  response.headers['Cache-Control'] = cacheControl;
  response.headers['ETag'] = etag;
  response.body = data;
  return response;
}
