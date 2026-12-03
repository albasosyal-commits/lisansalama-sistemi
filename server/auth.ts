/**
 * Yönetici kimlik doğrulaması (sunucu tarafı).
 *
 * Önceden panel girişi yalnızca tarayıcıda yapılıyordu (şifre JS paketinin ve açık GitHub reposunun içindeydi) ve
 * /api/* yönetim uçları hiçbir kimlik sormuyordu: adresi bilen herkes lisans listesini anahtarlarıyla okuyabiliyor,
 * süre uzatabiliyor, RSA anahtarını yenileyip tüm müşteri uygulamalarını kilitleyebiliyordu.
 *
 * Ortam değişkenleri (Vercel → lisansalama-sistemi):
 *   ADMIN_USERNAME        panel kullanıcı adı (yoksa "admin")
 *   ADMIN_PASSWORD_HASH   scrypt özeti: "scrypt$<saltHex>$<hashHex>" — `node scripts/admin-sifre.mjs` üretir
 *   ADMIN_SESSION_SECRET  oturum anahtarlarını imzalayan gizli değer (en az 32 karakter)
 * Herhangi biri eksikse giriş ve tüm yönetim uçları KAPALI kalır (fail-closed); müşteri uçları etkilenmez.
 */
import crypto from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';

const SESSION_HOURS = 12;

function cfg() {
  return {
    username: (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
    passwordHash: (process.env.ADMIN_PASSWORD_HASH || '').trim(),
    secret: (process.env.ADMIN_SESSION_SECRET || '').trim(),
  };
}

export function isAuthConfigured(): boolean {
  const c = cfg();
  return c.passwordHash.startsWith('scrypt$') && c.secret.length >= 32;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [alg, saltHex, hashHex] = stored.split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const sign = (data: string, secret: string) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

function issueToken(username: string): { token: string; expiresAt: string } {
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  const body = b64url(JSON.stringify({ u: username, exp }));
  return { token: `${body}.${sign(body, cfg().secret)}`, expiresAt: new Date(exp).toISOString() };
}

/** Geçerli bir oturum anahtarıysa kullanıcı adını döner */
export function verifyToken(token: string | undefined | null): string | null {
  if (!token || !isAuthConfigured()) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const good = sign(body, cfg().secret);
  const a = Buffer.from(sig), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof p.exp !== 'number' || p.exp < Date.now()) return null;
    return typeof p.u === 'string' ? p.u : null;
  } catch {
    return null;
  }
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers['authorization'];
  const v = Array.isArray(h) ? h[0] : h;
  return v && /^Bearer\s+/i.test(v) ? v.replace(/^Bearer\s+/i, '').trim() : null;
}

/**
 * Yönetim uçlarının başında çağrılır. Oturum yoksa 401 (yapılandırma eksikse 503) yazar ve false döner.
 */
export function requireAdmin(req: IncomingMessage, res: ServerResponse): boolean {
  if (!isAuthConfigured()) {
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: false, error: 'AUTH_NOT_CONFIGURED', message: 'Sunucuda yönetici girişi yapılandırılmamış (ADMIN_PASSWORD_HASH / ADMIN_SESSION_SECRET).' }));
    return false;
  }
  if (!verifyToken(bearer(req))) {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ success: false, error: 'UNAUTHORIZED', message: 'Oturum gerekli veya süresi doldu. Lütfen tekrar giriş yapın.' }));
    return false;
  }
  return true;
}

// Kaba kuvvet denemelerine karşı: aynı örnekte IP başına 15 dakikada en çok 10 hatalı deneme + her hatada gecikme
const failures = new Map<string, { n: number; first: number }>();
const WINDOW = 15 * 60 * 1000;

function clientIp(req: IncomingMessage): string {
  const f = req.headers['x-forwarded-for'];
  const v = Array.isArray(f) ? f[0] : f;
  return (v || req.socket?.remoteAddress || '?').split(',')[0].trim();
}

export async function handleLogin(
  req: IncomingMessage & { body?: any },
  res: ServerResponse
): Promise<void> {
  res.setHeader('Content-Type', 'application/json');
  if (!isAuthConfigured()) {
    res.statusCode = 503;
    res.end(JSON.stringify({ success: false, error: 'AUTH_NOT_CONFIGURED', message: 'Sunucuda yönetici girişi yapılandırılmamış.' }));
    return;
  }
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (f && Date.now() - f.first < WINDOW && f.n >= 10) {
    res.statusCode = 429;
    res.end(JSON.stringify({ success: false, error: 'TOO_MANY_ATTEMPTS', message: 'Çok fazla hatalı deneme. 15 dakika sonra tekrar deneyin.' }));
    return;
  }
  const { username, password } = req.body || {};
  const c = cfg();
  const ok =
    typeof username === 'string' &&
    typeof password === 'string' &&
    password.length > 0 &&
    username.trim().toLowerCase() === c.username &&
    verifyPassword(password, c.passwordHash);
  if (!ok) {
    const cur = f && Date.now() - f.first < WINDOW ? f : { n: 0, first: Date.now() };
    cur.n++;
    failures.set(ip, cur);
    await new Promise(r => setTimeout(r, 800));
    res.statusCode = 401;
    res.end(JSON.stringify({ success: false, error: 'INVALID_CREDENTIALS', message: 'Kullanıcı adı veya şifre hatalı.' }));
    return;
  }
  failures.delete(ip);
  const { token, expiresAt } = issueToken(c.username);
  res.statusCode = 200;
  res.end(JSON.stringify({ success: true, token, expiresAt, username: c.username }));
}
