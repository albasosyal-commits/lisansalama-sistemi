// Yönetici kimlik doğrulaması testleri: npx tsx scripts/test-auth.mts
// Yalnız okuma yapar; değiştiren uçlar kimlik kontrolünde reddedildiği için veritabanına ulaşmaz.
import { hashPassword } from '../server/auth.ts';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD_HASH = hashPassword('deneme-sifre-123');
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(40);

const auth = (await import('../api/auth.ts')).default;
const licenses = (await import('../api/licenses.ts')).default;
const item = (await import('../api/license-item.ts')).default;
const keys = (await import('../api/keys.ts')).default;
const status = (await import('../api/status.ts')).default;
const products = (await import('../api/products.ts')).default;
const verify = (await import('../api/v1/verify.ts')).default;
const finance = (await import('../api/finance.ts')).default;

function call(h: any, { method = 'GET', body, query = {}, token }: any = {}) {
  return new Promise<{ status: number; json: any }>(async (resolve) => {
    const headers: any = { 'x-forwarded-for': '10.0.0.' + Math.floor(Math.random() * 200) };
    if (token) headers.authorization = 'Bearer ' + token;
    let code = 200; let out = '';
    const res: any = { setHeader() {}, set statusCode(v: number) { code = v; }, get statusCode() { return code; },
      end(s?: string) { out = s || ''; let j: any = null; try { j = JSON.parse(out); } catch {} resolve({ status: code, json: j }); } };
    await h({ method, body, query, headers, socket: {} }, res);
  });
}
let fail = 0;
const check = (name: string, cond: boolean, extra?: any) => { console.log(`${cond ? '✓' : '✗'} ${name}${cond ? '' : ' → ' + JSON.stringify(extra)}`); if (!cond) fail++; };

let r = await call(auth, { method: 'POST', body: { username: 'admin', password: 'yanlis' } });
check('yanlış şifre 401', r.status === 401, r);
r = await call(auth, { method: 'POST', body: { username: 'admin', password: 'deneme-sifre-123' } });
check('doğru şifre token verir', r.status === 200 && !!r.json?.token, r);
const token = r.json.token;
r = await call(auth, { token }); check('GET /api/auth token geçerli', r.status === 200, r);
r = await call(auth, { token: token.slice(0, -2) + 'xx' }); check('bozuk token 401', r.status === 401, r);

r = await call(licenses); check('GET /api/licenses tokensız 401', r.status === 401, r);
r = await call(licenses, { method: 'POST', body: {} }); check('POST /api/licenses tokensız 401', r.status === 401, r);
r = await call(item, { method: 'PATCH', query: { id: 'x', action: 'extend' }, body: { extendDays: 365 } }); check('extend tokensız 401', r.status === 401, r);
r = await call(item, { method: 'PATCH', query: { id: 'x', action: 'status' }, body: { status: 'revoked' } }); check('status tokensız 401', r.status === 401, r);
r = await call(item, { method: 'DELETE', query: { id: 'x' } }); check('delete tokensız 401', r.status === 401, r);
r = await call(item, { method: 'PATCH', query: { id: 'x', action: 'usage' }, body: { action: 'reset_usage' } }); check('usage reset_usage tokensız 401', r.status === 401, r);
r = await call(item, { method: 'PATCH', query: { id: 'x', action: 'app' }, body: {} }); check('app tokensız 401', r.status === 401, r);
r = await call(keys, { method: 'POST', query: { action: 'regenerate' } }); check('anahtar yenileme tokensız 401', r.status === 401, r);
r = await call(status); check('status tokensız 401', r.status === 401, r);
r = await call(products); check('products tokensız 401', r.status === 401, r);

// Müşteri uçları açık kalmalı
r = await call(item, { method: 'PATCH', query: { id: 'olmayan-lisans-id', action: 'usage' }, body: { action: 'mark_removed' } });
check('usage mark_removed tokensız geçer (404 = kimlik engeli yok)', r.status === 404, r);
r = await call(verify, { method: 'POST', body: { license_key: 'bozuk.anahtar', product_id: 'x' } });
check('v1/verify açık (geçersiz imza cevabı)', r.status === 200 && r.json?.error === 'INVALID_SIGNATURE', r);
r = await call(keys); check('GET /api/keys açık', r.status === 200, r);

// Tokenla yönetim ucu çalışmalı (salt okuma)
r = await call(licenses, { token }); check('GET /api/licenses tokenla 200', r.status === 200 && Array.isArray(r.json?.data), { s: r.status });

r = await call(finance); check('finance tokensız 401', r.status === 401, r);
r = await call(finance, { method: 'POST', body: { op: 'delete', kind: 'expenses', id: 'x' } }); check('finance silme tokensız 401', r.status === 401, r);
r = await call(finance, { token }); check('finance tokenla 200', r.status === 200 && Array.isArray(r.json?.data?.periods), { s: r.status, m: r.json?.message });
r = await call(finance, { method: 'POST', token, body: { op: 'add', kind: 'hacked' } }); check('finance geçersiz tür 400', r.status === 400, r);

// Yapılandırma yoksa kapalı
delete process.env.ADMIN_SESSION_SECRET;
r = await call(licenses, { token }); check('yapılandırma eksikse 503', r.status === 503, r);
r = await call(auth, { method: 'POST', body: { username: 'admin', password: 'deneme-sifre-123' } }); check('yapılandırma eksikse giriş 503', r.status === 503, r);

console.log(fail ? `\n${fail} test BAŞARISIZ` : '\nTüm testler geçti');
process.exit(fail ? 1 : 0);
