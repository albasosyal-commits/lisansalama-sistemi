#!/usr/bin/env node
/**
 * Lisans Yöneticisi panel şifresini ayarlar / değiştirir.
 *
 *   node scripts/admin-sifre.mjs
 *
 * Şifre ekranda gösterilmeden iki kez sorulur, scrypt özeti çıkarılır ve Vercel'deki `lisansalama-sistemi`
 * projesinin production ortamına ADMIN_PASSWORD_HASH olarak yazılır (düz şifre hiçbir yere kaydedilmez).
 * ADMIN_SESSION_SECRET yoksa rastgele üretilip eklenir. Ardından yeniden yayın gerekir (betik sonunda sorar).
 * Gerekli: Vercel CLI ile alba09 ekibine giriş yapılmış olması (`vercel login`).
 */
import crypto from 'crypto';
import { spawnSync } from 'child_process';
import readline from 'readline';

const SCOPE = ['--scope', 'alba09'];
const PROJECT = ['--project', 'lisansalama-sistemi'];
const isWin = process.platform === 'win32';

function vercel(args, input) {
  const r = spawnSync(isWin ? 'vercel.cmd' : 'vercel', [...args, ...SCOPE, ...PROJECT], {
    input, encoding: 'utf8', shell: isWin, stdio: [input === undefined ? 'inherit' : 'pipe', 'pipe', 'pipe'],
  });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
}

function askHidden(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(s); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}
function ask(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => { rl.close(); resolve(a.trim()); });
  });
}

function setEnv(name, value) {
  vercel(['env', 'rm', name, 'production', '--yes']);
  const r = vercel(['env', 'add', name, 'production'], value);
  if (!r.ok) { console.error(`\n${name} yazılamadı:\n${r.out}`); process.exit(1); }
}

let p1 = '';
for (;;) {
  p1 = await askHidden('Yeni panel şifresi (en az 10 karakter, ekranda görünmez): ');
  if (p1.length < 10) { console.log(`✗ ${p1.length} karakter yazdınız, en az 10 olmalı. Tekrar deneyin.\n`); continue; }
  const p2 = await askHidden('Şifre (tekrar): ');
  if (p1 !== p2) { console.log('✗ İki şifre aynı değil. Tekrar deneyin.\n'); continue; }
  break;
}

const salt = crypto.randomBytes(16);
const hash = `scrypt$${salt.toString('hex')}$${crypto.scryptSync(p1, salt, 64).toString('hex')}`;

console.log('Vercel ortam değişkenleri kontrol ediliyor…');
const list = vercel(['env', 'ls', 'production']).out;

setEnv('ADMIN_PASSWORD_HASH', hash);
console.log('✓ ADMIN_PASSWORD_HASH yazıldı');

if (!/\bADMIN_SESSION_SECRET\b/.test(list)) {
  setEnv('ADMIN_SESSION_SECRET', crypto.randomBytes(48).toString('base64url'));
  console.log('✓ ADMIN_SESSION_SECRET üretildi');
}
if (!/\bADMIN_USERNAME\b/.test(list)) {
  const u = (await ask('Panel kullanıcı adı [admin]: ')) || 'admin';
  setEnv('ADMIN_USERNAME', u);
  console.log(`✓ ADMIN_USERNAME = ${u}`);
}

console.log('\nTamam. Yeni şifre bir sonraki yayında geçerli olur (açık oturumlar 12 saat içinde düşer).');
