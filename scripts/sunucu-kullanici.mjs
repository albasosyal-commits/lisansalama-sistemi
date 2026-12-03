#!/usr/bin/env node
/**
 * Sunucunun Firestore'a bağlanacağı Firebase Auth kullanıcısını oluşturur / şifresini Vercel'e yazar.
 *
 *   node scripts/sunucu-kullanici.mjs [eposta]
 *
 * Firestore kuralları yalnız bu kullanıcının UID'sine izin verir (firestore.rules). Hizmet hesabı anahtarı
 * kuruluş politikasıyla engellendiği için sunucu bu kullanıcıyla e-posta/şifre girişi yapar.
 * Şifre ekranda gösterilmeden sorulur; Vercel'e FIREBASE_SERVER_EMAIL / FIREBASE_SERVER_PASSWORD olarak yazılır.
 * Kullanıcı zaten varsa şifreyle giriş denenir (şifre değişikliği Firebase Console'dan yapılır, sonra bu betik tekrar çalıştırılır).
 */
import { spawnSync } from 'child_process';
import readline from 'readline';

let API_KEY = '';
const EMAIL = (process.argv[2] || 'inancunall@gmail.com').trim().toLowerCase();
const SCOPE = ['--scope', 'alba09', '--project', 'lisansalama-sistemi'];
const isWin = process.platform === 'win32';

function vercel(args, input) {
  const r = spawnSync(isWin ? 'vercel.cmd' : 'vercel', [...args, ...SCOPE], {
    input, encoding: 'utf8', shell: isWin, stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'pipe'],
  });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
}
function setEnv(name, value) {
  vercel(['env', 'rm', name, 'production', '--yes']);
  const r = vercel(['env', 'add', name, 'production'], value);
  if (!r.ok) { console.error(`\n${name} yazılamadı:\n${r.out}`); process.exit(1); }
}
function askHidden(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}
async function idt(method, body) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${method}?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { ok: r.ok, json: await r.json().catch(() => ({})) };
}

console.log(`Sunucu kullanıcısı: ${EMAIL}`);

// Sunucuya özel API anahtarı (Google Cloud → Kimlik bilgileri → "Lisans sunucusu (Vercel)"; site kısıtı yok,
// yalnız Identity Toolkit + Token Service + Cloud Firestore). Tarayıcı anahtarı yalnız belirli sitelere izinli
// olduğu için sunucudan yapılan giriş istekleri onunla reddediliyor.
for (;;) {
  API_KEY = (await askHidden('Sunucu API anahtarını yapıştırın (AIza ile başlar, ekranda görünmez): ')).trim();
  if (/^AIza[0-9A-Za-z_\-]{30,}$/.test(API_KEY)) break;
  console.log('✗ Bu bir API anahtarına benzemiyor (AIza ile başlamalı). Tekrar yapıştırın.\n');
}
const probe = await idt('signUp', { email: 'gecersiz-eposta', password: 'x' });
if (/referer|API key not valid|API_KEY/i.test(probe.json?.error?.message || '')) {
  console.error('✗ Anahtar kabul edilmedi:', probe.json.error.message); process.exit(1);
}
setEnv('FIREBASE_API_KEY', API_KEY);
console.log("✓ FIREBASE_API_KEY Vercel'e yazıldı\n");
let p1 = '';
for (;;) {
  p1 = await askHidden('Bu kullanıcı için şifre (en az 12 karakter, ekranda görünmez): ');
  if (p1.length < 12) { console.log(`✗ ${p1.length} karakter yazdınız, en az 12 olmalı. Tekrar deneyin.\n`); continue; }
  const p2 = await askHidden('Şifre (tekrar): ');
  if (p1 !== p2) { console.log('✗ İki şifre aynı değil. Tekrar deneyin.\n'); continue; }
  break;
}

let res = await idt('signUp', { email: EMAIL, password: p1, returnSecureToken: true });
if (!res.ok && res.json?.error?.message === 'EMAIL_EXISTS') {
  console.log('Kullanıcı zaten var, şifreyle giriş deneniyor…');
  res = await idt('signInWithPassword', { email: EMAIL, password: p1, returnSecureToken: true });
}
if (!res.ok) { console.error('Firebase hatası:', res.json?.error?.message || res.json); process.exit(1); }
const uid = res.json.localId;
console.log(`✓ Firebase kullanıcısı hazır (UID: ${uid})`);

setEnv('FIREBASE_SERVER_EMAIL', EMAIL);
setEnv('FIREBASE_SERVER_PASSWORD', p1);
setEnv('FIREBASE_SERVER_UID', uid);
console.log('✓ Vercel ortam değişkenleri yazıldı (FIREBASE_SERVER_EMAIL / PASSWORD / UID)');
console.log('\nTamam. Bu pencereyi kapatabilirsiniz.');
