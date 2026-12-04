// Authentification du dashboard :
//  - mot de passe haché en scrypt (sel aléatoire), jamais stocké en clair
//  - sessions par jeton aléatoire (stocké haché en SHA-256), cookie HttpOnly
//  - protection CSRF par en-tête X-CSRF-Token lié à la session
//  - rate-limiting des tentatives de connexion par IP
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

// Paramètres scrypt par défaut (nouveaux mots de passe) : N=2^16, r=8, p=1
// Compromis OWASP entre le minimum (2^15) et le recommandé (2^17) : ~64 Mo
// et ~100 ms par vérification, résistant aux attaques GPU/ASIC.
const DEFAULT_SCRYPT = { N: 65536, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const SESSION_COOKIE = 'arianguard_session';

export class AuthService {
  constructor({ authFile, credentialsFile, sessionTtlHours = 24, maxLoginAttempts = 5, lockoutMinutes = 15, logger }) {
    this.authFile = authFile;
    this.credentialsFile = credentialsFile;
    this.sessionTtlMs = sessionTtlHours * 3600 * 1000;
    this.maxLoginAttempts = maxLoginAttempts;
    this.lockoutMs = lockoutMinutes * 60 * 1000;
    this.logger = logger;
    this.sessions = new Map(); // hash(token) -> { createdAt, expiresAt, csrf }
    this.attempts = new Map(); // ip -> { count, lockedUntil }
    this._loadOrCreatePassword();
  }

  _loadOrCreatePassword() {
    fs.mkdirSync(path.dirname(this.authFile), { recursive: true });
    if (fs.existsSync(this.authFile)) {
      const { salt, hash, params } = JSON.parse(fs.readFileSync(this.authFile, 'utf8'));
      this.salt = Buffer.from(salt, 'hex');
      this.hash = Buffer.from(hash, 'hex');
      // Les anciens hash (N=2^14) restent vérifiables grâce aux params stockés
      this.scryptParams = params || { N: 16384, r: 8, p: 1 };
    } else {
      // Premier démarrage : génère un mot de passe aléatoire affiché une fois.
      const password = randomBytes(18).toString('base64url');
      this._setPassword(password);
      fs.writeFileSync(this.credentialsFile, `Arianguard — identifiants initiaux (à changer ensuite) :\nURL      : voir la config web\nMot de passe : ${password}\n`, { mode: 0o600 });
      this.logger.warn('Mot de passe admin généré (premier démarrage)', { fichier: this.credentialsFile });
    }
  }

  _setPassword(password) {
    this.salt = randomBytes(16);
    this.scryptParams = { ...DEFAULT_SCRYPT };
    this.hash = scryptSync(password, this.salt, 64, this.scryptParams);
    fs.writeFileSync(this.authFile, JSON.stringify({
      salt: this.salt.toString('hex'),
      hash: this.hash.toString('hex'),
      params: this.scryptParams,
      updatedAt: new Date().toISOString(),
    }, null, 2), { mode: 0o600 });
  }

  verifyPassword(password) {
    const candidate = scryptSync(String(password ?? ''), this.salt, 64, this.scryptParams || DEFAULT_SCRYPT);
    return timingSafeEqual(candidate, this.hash);
  }

  changePassword(newPassword) {
    this._setPassword(newPassword);
    this.sessions.clear();
    this.logger.info('Mot de passe admin changé');
  }

  /** Vérifie le rate-limiting. Retourne true si l'IP est bloquée. */
  isLocked(ip) {
    const a = this.attempts.get(ip);
    if (a && a.lockedUntil && a.lockedUntil > Date.now()) return true;
    if (a && a.lockedUntil && a.lockedUntil <= Date.now()) this.attempts.delete(ip);
    return false;
  }

  registerFailedAttempt(ip) {
    const a = this.attempts.get(ip) || { count: 0, lockedUntil: 0 };
    a.count++;
    if (a.count >= this.maxLoginAttempts) {
      a.lockedUntil = Date.now() + this.lockoutMs;
      this.logger.warn('IP verrouillée après trop de tentatives', { ip, minutes: this.lockoutMs / 60000 });
    }
    this.attempts.set(ip, a);
  }

  registerSuccess(ip) {
    this.attempts.delete(ip);
  }

  /** Crée une session. Retourne { token, csrf, cookie }. */
  createSession() {
    const token = randomBytes(32).toString('base64url');
    const csrf = randomBytes(24).toString('base64url');
    const now = Date.now();
    this.sessions.set(sha256(token), { createdAt: now, expiresAt: now + this.sessionTtlMs, csrf });
    return { token, csrf, cookie: `${SESSION_COOKIE}=${token}` };
  }

  _lookup(token) {
    if (!token) return null;
    const entry = this.sessions.get(sha256(token));
    if (!entry) return null;
    if (entry.expiresAt < Date.now()) {
      this.sessions.delete(sha256(token));
      return null;
    }
    return entry;
  }

  /** Valide un cookie de session. Retourne l'entrée de session ou null. */
  authenticate(cookieHeader) {
    const token = parseCookie(cookieHeader)[SESSION_COOKIE];
    return this._lookup(token);
  }

  validateCsrf(cookieHeader, csrfHeader) {
    const token = parseCookie(cookieHeader)[SESSION_COOKIE];
    const entry = this._lookup(token);
    if (!entry || !csrfHeader) return false;
    const a = Buffer.from(entry.csrf);
    const b = Buffer.from(String(csrfHeader));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  destroySession(cookieHeader) {
    const token = parseCookie(cookieHeader)[SESSION_COOKIE];
    if (token) this.sessions.delete(sha256(token));
  }

  sessionCookie(token, { secure }) {
    const attrs = ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`];
    if (secure) attrs.push('Secure');
    return `${SESSION_COOKIE}=${token}; ${attrs.join('; ')}`;
  }

  clearCookie() {
    return `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
  }
}

export function parseCookie(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function sha256(s) {
  return createHash('sha256').update(s).digest('hex');
}
