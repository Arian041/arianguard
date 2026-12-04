// Logger structuré minimaliste : niveaux, sortie JSON sur stdout + fichier optionnel.
import fs from 'node:fs';
import path from 'node:path';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

class Logger {
  constructor({ level = 'info', file = null } = {}) {
    this.level = LEVELS[level] ?? LEVELS.info;
    this.stream = file ? fs.createWriteStream(file, { flags: 'a' }) : null;
  }

  _write(level, msg, meta) {
    if (LEVELS[level] < this.level) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(meta || {}) });
    if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
    this.stream?.write(line + '\n');
  }

  debug(msg, meta) { this._write('debug', msg, meta); }
  info(msg, meta) { this._write('info', msg, meta); }
  warn(msg, meta) { this._write('warn', msg, meta); }
  error(msg, meta) { this._write('error', msg, meta); }
}

export function createLogger(opts) {
  return new Logger(opts);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function resolveDataPath(dataDir, ...parts) {
  return path.join(dataDir, ...parts);
}
