// Serveur web d'administration : HTTP ou HTTPS (selon config), sert le
// dashboard statique + l'API. Bind 127.0.0.1 par défaut (accès local sûr).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { Router, serveStatic } from './http.js';
import { buildApi } from './api.js';
import { ASSETS } from './assets.js';

export function createWebServer(ctx) {
  const router = new Router();
  buildApi(router, ctx);

  // Dashboard statique (tout le reste)
  router.get('/.*', async (req) => {
    if (req.path.startsWith('/api/')) return new ctx.Response().json({ error: 'Not found' }, 404);
    return serveStatic(ctx.publicDir, req.path === '/' ? '/index.html' : req.path, req, ASSETS);
  });

  const handler = (req, res) => router.handle(req, res, ctx);

  let server;
  if (ctx.config.web.tls?.enabled) {
    const { cert, key } = ctx.config.web.tls;
    const credentials = {
      cert: fs.readFileSync(cert),
      key: fs.readFileSync(key),
    };
    server = https.createServer(credentials, handler);
    ctx.isSecure = true;
  } else {
    server = http.createServer(handler);
    ctx.isSecure = false;
  }

  return {
    server,
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(ctx.config.web.port, ctx.config.web.bind, () => {
        ctx.logger.info('Dashboard démarré', {
          url: `${ctx.isSecure ? 'https' : 'http'}://${ctx.config.web.bind}:${ctx.config.web.port}`,
          tls: ctx.isSecure,
        });
        resolve();
      });
    }),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
