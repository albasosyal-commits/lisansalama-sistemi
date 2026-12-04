import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  arrayUnion,
  getDocs,
  deleteDoc,
  writeBatch,
  Firestore,
} from "firebase/firestore";
import { getAuth, signInWithEmailAndPassword, setPersistence, inMemoryPersistence } from "firebase/auth";
import crypto from "crypto";
import path from "path";

// ----------------------------------------------------
// Master Key Encryption Helpers (AES-256-GCM)
// ----------------------------------------------------
// Özel imza anahtarı Firestore'da AES-256-GCM ile şifreli durur; şifre YALNIZ Vercel ortam değişkeni
// LICENSE_MASTER_SECRET'tır (repo herkese açık — kodda yedek şifre OLMAMALI). 3 Aralık 2026 öncesi anahtar,
// repodaki eski yedek şifreyle şifreliydi (LEGACY_MASTER_SECRET); yalnız `encrypted_with !== "env"` olan
// eski kayıtları çözmek için kullanılır, yeni anahtar asla onunla şifrelenmez.
const LEGACY_MASTER_SECRET = "lisans-sistemi-guvenli-anahtar-2026-secret-passphrase";
function masterSecret(): string {
  const s = process.env.LICENSE_MASTER_SECRET || "";
  if (s.length < 32) {
    throw new Error("LICENSE_MASTER_SECRET tanımlı değil (en az 32 karakter). İmza anahtarı işlemleri kapalı.");
  }
  return s;
}
/** Anahtar yenilemede eski açık anahtarla imzalı lisansların kabul edildiği geçiş süresi. */
const LEGACY_KEY_GRACE_DAYS = 14;

export interface StoredKeyConfig {
  algorithm: string;
  keySize: number;
  created_at: string;
  fingerprint: string;
  publicKey: string;
  encryptedPrivateKey: {
    encrypted: string;
    iv: string;
    tag: string;
    salt: string;
  };
  /** "env": LICENSE_MASTER_SECRET ile şifreli. Yoksa eski (repodaki) yedek şifreyle şifreli. */
  encrypted_with?: string;
  /** Yenilemeden önceki açık anahtarlar — yalnız previous_until'e kadar, kulüplerin yeni anahtara geçişi için. */
  previousPublicKeys?: string[];
  previous_until?: string;
}

export interface Product {
  id: string;
  name: string;
  productId: string;
  description: string;
  version: string;
  created_at: string;
  licenseCount?: number;
  activeLicenseCount?: number;
  /** Sosyalritim mobil uygulamasında kullanılan ürün mü (onaylı kulüp listesi için) */
  mobile_app?: boolean;
}

export interface LicenseActivityLog {
  id: string;
  timestamp: string;
  action:
    | 'created'
    | 'extended'
    | 'paused'
    | 'unpaused'
    | 'revoked'
    | 'reactivated'
    | 'activated'
    | 'used'
    | 'reset_usage'
    | 'removed_from_app'
    | 'app_domain'
    | 'resigned';
  description: string;
  details?: Record<string, any>;
}

export interface LicensePayload {
  license_id: string;
  product_id: string;
  license_type: "demo" | "yearly" | "custom";
  customer: string;
  issued_at: string;
  expires_at: string;
  machine_id: string | null;
  extra?: Record<string, unknown>;
}

export interface StoredLicense {
  license_id: string;
  product_id: string;
  product_name?: string;
  license_type: "demo" | "yearly" | "custom";
  customer: string;
  issued_at: string;
  expires_at: string;
  machine_id: string | null;
  status: "active" | "revoked" | "paused";
  raw_key: string;
  created_at: string;
  revoked_at?: string | null;
  paused_at?: string | null;
  notes?: string;
  extra?: Record<string, unknown>;
  logs?: LicenseActivityLog[];
  is_used?: boolean;
  first_used_at?: string | null;
  last_used_at?: string | null;
  usage_count?: number;
  last_machine_id?: string | null;
  app_version?: string | null;
  removed_from_app?: boolean;
  removed_from_app_at?: string | null;
  /** Kulübün site adresi (Sosyalritim mobil uygulaması). İmzalı payload'a GİRMEZ. */
  app_domain?: string | null;
}

// AES-256-GCM Encryption
export function encryptPrivateKey(
  privateKeyPem: string,
  secret: string
): { encrypted: string; iv: string; tag: string; salt: string } {
  const salt = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(secret, salt, 100000, 32, "sha256");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  let encrypted = cipher.update(privateKeyPem, "utf8", "hex");
  encrypted += cipher.final("hex");
  const tag = cipher.getAuthTag().toString("hex");
  return {
    encrypted,
    iv: iv.toString("hex"),
    tag,
    salt: salt.toString("hex"),
  };
}

// AES-256-GCM Decryption
export function decryptPrivateKey(
  data: { encrypted: string; iv: string; tag: string; salt: string },
  secret: string
): string {
  const salt = Buffer.from(data.salt, "hex");
  const key = crypto.pbkdf2Sync(secret, salt, 100000, 32, "sha256");
  const iv = Buffer.from(data.iv, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(Buffer.from(data.tag, "hex"));
  let decrypted = decipher.update(data.encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function getFingerprint(publicKeyPem: string): string {
  const cleaned = publicKeyPem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  const hash = crypto
    .createHash("sha256")
    .update(Buffer.from(cleaned, "base64"))
    .digest("hex");
  return hash.match(/.{1,2}/g)?.join(":").toUpperCase() || hash;
}

// Sanitize objects for Firestore (removes undefined values).
// ÖNEMLİ: Diziler (ör. logs) de recursive olarak temizlenir — eskiden diziler
// atlanıyordu, bu yüzden ör. addLicenseLog'un eklediği { details: undefined }
// alanı içeren bir log kaydı Firestore'a "Unsupported field value: undefined"
// hatasıyla yazma başarısız oluyordu (ör. lisansı yeniden aktif etme sırasında).
export function sanitizeForFirestore<T>(obj: T): T {
  if (obj === undefined || obj === null) {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForFirestore(item)) as any;
  }
  if (typeof obj === "object") {
    const clean: any = {};
    for (const [key, value] of Object.entries(obj as Record<string, any>)) {
      if (value === undefined) {
        continue;
      }
      clean[key] = sanitizeForFirestore(value);
    }
    return clean as T;
  }
  return obj;
}


// ----------------------------------------------------
// Firestore Collections Specification
// ----------------------------------------------------
export const COLLECTIONS = {
  KEYS: "license_keys",
  PRODUCTS: "license_products",
  LICENSES: "licenses",
};

export const SYSTEM_KEY_DOC_ID = "system_keys";

// ----------------------------------------------------
// Firebase Initializer
// ----------------------------------------------------
let dbReady: Promise<Firestore> | null = null;

/**
 * Firestore bağlantısı. FIREBASE_SERVER_EMAIL / FIREBASE_SERVER_PASSWORD tanımlıysa önce bu Firebase Auth
 * kullanıcısıyla giriş yapılır: Firestore kuralları (firestore.rules) yalnız bu kullanıcının UID'sine izin verir.
 * (Hizmet hesabı anahtarı kuruluş politikasıyla engelli olduğu için firebase-admin yerine bu yol kullanılıyor.)
 * Giriş başarısız olursa hata fırlatılır — sessizce yetkisiz devam edilmez.
 */
export function getFirestoreDb(): Promise<Firestore> {
  if (dbReady) return dbReady;

  const firebaseConfig = {
    projectId:
      process.env.FIREBASE_PROJECT_ID || "project-2f92977a-3f04-4243-aee",
    appId:
      process.env.FIREBASE_APP_ID || "1:442102724532:web:c34620e3d8ec71a2cfa4e1",
    apiKey:
      process.env.FIREBASE_API_KEY || "AIzaSyBkVyJGHQmlKf-jjL6Q-MefI92pSTEOL0E",
    authDomain:
      process.env.FIREBASE_AUTH_DOMAIN ||
      "project-2f92977a-3f04-4243-aee.firebaseapp.com",
  };

  const databaseId =
    process.env.FIREBASE_DATABASE_ID || "lisanslamaaaa";

  dbReady = (async () => {
    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    const email = (process.env.FIREBASE_SERVER_EMAIL || "").trim();
    const password = process.env.FIREBASE_SERVER_PASSWORD || "";
    if (email && password) {
      const auth = getAuth(app);
      if (!auth.currentUser) {
        await setPersistence(auth, inMemoryPersistence).catch(() => {});
        await signInWithEmailAndPassword(auth, email, password);
      }
    }
    return getFirestore(app, databaseId);
  })();
  dbReady.catch((err) => {
    console.error("Firestore sunucu girişi başarısız:", err?.code || err?.message || err);
    dbReady = null; // bir sonraki istekte yeniden denensin
  });
  return dbReady;
}

// ----------------------------------------------------
// In-Memory Fast Cache / Fallback
// ----------------------------------------------------
let cachedKeyConfig: StoredKeyConfig | null = null;
let cachedProducts: Product[] | null = null;
let cachedLicenses: StoredLicense[] | null = null;

// ----------------------------------------------------
// 1. Key Management Repository
// ----------------------------------------------------
export async function getStoredKeyConfig(): Promise<StoredKeyConfig> {
  if (cachedKeyConfig) return cachedKeyConfig;

  try {
    const db = await getFirestoreDb();
    const docRef = doc(db, COLLECTIONS.KEYS, SYSTEM_KEY_DOC_ID);
    const snap = await getDoc(docRef);

    if (snap.exists()) {
      const data = snap.data() as StoredKeyConfig;
      if (data?.publicKey && data?.encryptedPrivateKey) {
        cachedKeyConfig = data;
        return data;
      }
    }

    // Belge gerçekten yoksa (ilk kurulum) yeni bir anahtar çifti üretilir. (Eskiden repodaki sabit anahtar
    // yazılıyordu; repo herkese açık olduğu için o anahtar sızmış sayılır ve asla kullanılmamalı.)
    const fresh = await createKeyConfig(null);
    await setDoc(docRef, sanitizeForFirestore(fresh), { merge: true });
    cachedKeyConfig = fresh;
    return fresh;
  } catch (err) {
    // Okuma HATASINDA varsayılan anahtara geçilmez: anahtar yenilenmişse bu, tüm müşteri lisanslarını
    // "imza geçersiz" gösterip uygulamaları kilitler. Hata yukarı iletilir (verify 5xx döner; müşteri
    // uygulamaları bunu "sunucuya ulaşılamadı" sayıp çevrimdışı doğrulamayla devam eder).
    console.error("Firestore getStoredKeyConfig hatası:", err);
    throw err;
  }
}

export async function saveStoredKeyConfig(config: StoredKeyConfig): Promise<void> {
  // Hata yutulmaz: anahtar yazılamadan lisanslar yeni anahtarla imzalanırsa hepsi geçersiz olur.
  const db = await getFirestoreDb();
  const docRef = doc(db, COLLECTIONS.KEYS, SYSTEM_KEY_DOC_ID);
  await setDoc(docRef, sanitizeForFirestore(config));
  cachedKeyConfig = config;
}

export async function getPrivateKeyPem(): Promise<string> {
  const config = await getStoredKeyConfig();
  if (config.encrypted_with === "env") return decryptPrivateKey(config.encryptedPrivateKey, masterSecret());
  // Yenilemeden önceki eski kayıt (repodaki yedek şifreyle şifreli) — yenileme yapılana kadar süre uzatma çalışsın.
  return decryptPrivateKey(config.encryptedPrivateKey, LEGACY_MASTER_SECRET);
}

/** Geçiş süresi içindeyse eski açık anahtarlar; değilse boş. */
export async function getLegacyPublicKeys(): Promise<string[]> {
  const config = await getStoredKeyConfig();
  if (!config.previousPublicKeys?.length || !config.previous_until) return [];
  if (Date.now() > new Date(config.previous_until).getTime()) return [];
  return config.previousPublicKeys;
}

export async function getPublicKeyPem(): Promise<string> {
  const config = await getStoredKeyConfig();
  return config.publicKey;
}

export async function getKeyMetadata() {
  const config = await getStoredKeyConfig();
  return {
    algorithm: config.algorithm || "RSA-SHA256 (2048 bit)",
    keySize: config.keySize || 2048,
    created_at: config.created_at,
    fingerprint: config.fingerprint,
    publicKey: config.publicKey,
  };
}

function createKeyConfig(previous: StoredKeyConfig | null): StoredKeyConfig & { privateKeyPem: string } {
  const secret = masterSecret(); // anahtar üretmeden önce: şifre yoksa hiçbir şey değişmesin
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const now = Date.now();
  const config: StoredKeyConfig & { privateKeyPem: string } = {
    algorithm: "RSA-SHA256 (2048 bit)",
    keySize: 2048,
    created_at: new Date(now).toISOString(),
    fingerprint: getFingerprint(publicKey),
    publicKey,
    encryptedPrivateKey: encryptPrivateKey(privateKey, secret),
    encrypted_with: "env",
    privateKeyPem: privateKey,
  };
  if (previous?.publicKey) {
    config.previousPublicKeys = [previous.publicKey, ...(previous.previousPublicKeys || [])].slice(0, 3);
    config.previous_until = new Date(now + LEGACY_KEY_GRACE_DAYS * 86400000).toISOString();
  }
  return config;
}

function signWithKey(payload: LicensePayload, privateKeyPem: string): string {
  const payloadString = JSON.stringify(payload);
  const sign = crypto.createSign("SHA256");
  sign.update(payloadString);
  sign.end();
  return `${Buffer.from(payloadString, "utf8").toString("base64")}.${sign.sign(privateKeyPem).toString("base64")}`;
}

/**
 * Yeni anahtar çifti üretir ve TÜM lisansları aynı içerikle yeni anahtarla yeniden imzalar (raw_key).
 * Eski açık anahtar LEGACY_KEY_GRACE_DAYS gün boyunca /api/v1/verify'da kabul edilir: kulüp uygulamaları
 * eski anahtarla sorunca kilitlenmez, yanıttaki current_raw_key ile yeni anahtara geçer.
 */
export async function regenerateKeyPair(): Promise<StoredKeyConfig & { resigned: number; skipped: string[] }> {
  const previous = await getStoredKeyConfig();
  const { privateKeyPem, ...config } = createKeyConfig(previous);

  const db = await getFirestoreDb();
  const snap = await getDocs(collection(db, COLLECTIONS.LICENSES)); // önbellek değil, taze liste
  await saveStoredKeyConfig(config);

  let resigned = 0;
  const skipped: string[] = [];
  for (const d of snap.docs) {
    const lic = d.data() as StoredLicense;
    try {
      const payload = JSON.parse(Buffer.from(String(lic.raw_key || "").split(".")[0], "base64").toString("utf8"));
      if (!payload?.license_id) throw new Error("payload okunamadı");
      await updateLicenseFields(d.id, { raw_key: signWithKey(payload, privateKeyPem) }, {
        id: "log-" + crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        action: "resigned",
        description: `İmza anahtarı yenilendi; lisans yeni anahtarla yeniden imzalandı (parmak izi ${config.fingerprint.slice(0, 11)}…).`,
      });
      resigned++;
    } catch (e: any) {
      skipped.push(`${d.id}: ${e?.message || e}`);
    }
  }
  cachedLicenses = null;
  return { ...config, resigned, skipped };
}

// ----------------------------------------------------
// 2. Product Management Repository
// ----------------------------------------------------
export async function getProducts(): Promise<Product[]> {
  try {
    const db = await getFirestoreDb();
    const snap = await getDocs(collection(db, COLLECTIONS.PRODUCTS));

    if (snap.empty) {
      cachedProducts = [];
      return [];
    }

    const list: Product[] = [];
    snap.forEach((d) => {
      const data = d.data() as Product;
      list.push({
        ...data,
        id: data.id || data.productId || d.id,
        productId: data.productId || data.id || d.id,
      });
    });

    list.sort(
      (a, b) =>
        new Date(b.created_at || 0).getTime() -
        new Date(a.created_at || 0).getTime()
    );
    cachedProducts = list;
    return list;
  } catch (err) {
    console.warn("Firestore getProducts fallback:", err);
    return cachedProducts || [];
  }
}

export async function saveProduct(product: Product): Promise<void> {
  const db = await getFirestoreDb();
  const cleanProductId = product.productId.trim().toLowerCase();
  const cleanProduct: Product = {
    ...product,
    id: cleanProductId,
    productId: cleanProductId,
  };

  const docRef = doc(db, COLLECTIONS.PRODUCTS, cleanProductId);
  await setDoc(docRef, sanitizeForFirestore(cleanProduct), { merge: true });

  if (cachedProducts) {
    const idx = cachedProducts.findIndex((p) => p.productId === cleanProductId || p.id === cleanProductId);
    if (idx >= 0) {
      cachedProducts[idx] = cleanProduct;
    } else {
      cachedProducts.unshift(cleanProduct);
    }
  }
}

export async function deleteProduct(productIdOrId: string): Promise<void> {
  const db = await getFirestoreDb();
  const cleanId = productIdOrId.trim().toLowerCase();
  
  // Try deleting document by ID
  await deleteDoc(doc(db, COLLECTIONS.PRODUCTS, cleanId));

  if (cachedProducts) {
    cachedProducts = cachedProducts.filter((p) => p.productId !== cleanId && p.id !== cleanId);
  }
}

// ----------------------------------------------------
// 3. Licenses Management Repository
// ----------------------------------------------------
export async function getLicenses(): Promise<StoredLicense[]> {
  try {
    const db = await getFirestoreDb();
    const snap = await getDocs(collection(db, COLLECTIONS.LICENSES));

    const list: StoredLicense[] = [];
    snap.forEach((d) => {
      const lic = d.data() as StoredLicense;
      list.push(lic);
    });

    list.sort(
      (a, b) =>
        new Date(b.created_at || b.issued_at || 0).getTime() -
        new Date(a.created_at || a.issued_at || 0).getTime()
    );
    cachedLicenses = list;
    return list;
  } catch (err) {
    console.warn("Firestore getLicenses fallback:", err);
    return cachedLicenses || [];
  }
}

export async function getLicenseById(licenseId: string): Promise<StoredLicense | null> {
  // ÖNEMLİ: Bellek-içi cache'i ÖNCELİKLİ okuma kaynağı olarak KULLANMA.
  // Vercel serverless fonksiyonları eşzamanlı (concurrent) istekleri aynı
  // sıcak instance üzerinde işleyebilir; cache-first bir okuma + tüm nesneyi
  // geri yazan bir saveLicense çağrısı ("read-modify-write") bir araya
  // gelince yarış durumu (race condition) oluşur: örneğin bir istek
  // pause/revoke öncesi eski durumu cache'den okur, pause işlemi Firestore'a
  // yazıldıktan SONRA bile eski nesneyi geri yazarak status alanını
  // sessizce eski haline döndürebilir. Bu gerçekten yaşandı (bkz. bir
  // lisansın hem status:"active" hem paused_at dolu şekilde bulunması).
  // Bu yüzden her çağrı Firestore'dan TAZE okur; cache sadece Firestore'a
  // hiç ulaşılamadığında (network hatası) son çare olarak kullanılır.
  try {
    const db = await getFirestoreDb();
    const docRef = doc(db, COLLECTIONS.LICENSES, licenseId);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const lic = snap.data() as StoredLicense;
      if (!cachedLicenses) cachedLicenses = [];
      const idx = cachedLicenses.findIndex((l) => l.license_id === licenseId);
      if (idx >= 0) cachedLicenses[idx] = lic;
      else cachedLicenses.unshift(lic);
      return lic;
    }
    return null;
  } catch (err) {
    console.warn("Firestore getLicenseById error, cache'e (varsa) düşülüyor:", err);
    if (cachedLicenses) {
      const cached = cachedLicenses.find((l) => l.license_id === licenseId);
      if (cached) return cached;
    }
    return null;
  }
}

export async function saveLicense(license: StoredLicense): Promise<void> {
  // Update in-memory cache synchronously first — subsequent reads are instant
  if (!cachedLicenses) cachedLicenses = [];
  const idx = cachedLicenses.findIndex((l) => l.license_id === license.license_id);
  if (idx >= 0) {
    cachedLicenses[idx] = license;
  } else {
    cachedLicenses.unshift(license);
  }

  // Persist to Firestore ve BEKLE (await). Vercel serverless fonksiyonları
  // yanıt gönderildikten hemen sonra donabildiği için burada "arka planda"
  // (non-blocking, await'siz) bir yazma yapılırsa Firestore'a hiç ulaşmadan
  // fonksiyon donabilir ve lisans güncellemesi sessizce kaybolur. Bu yüzden
  // in-memory cache (yalnızca uzun ömürlü yerel Express sunucusunda faydalı)
  // güncellendikten sonra Firestore yazması mutlaka await edilir.
  const db = await getFirestoreDb();
  const docRef = doc(db, COLLECTIONS.LICENSES, license.license_id);
  try {
    await setDoc(docRef, sanitizeForFirestore(license), { merge: true });
  } catch (err) {
    console.error("Firestore saveLicense write error:", err);
    throw err;
  }
}

/**
 * Sadece kullanım/telemetri alanlarını (is_used, usage_count, last_used_at, vb.)
 * hedefli şekilde (Firestore updateDoc ile) günceller — saveLicense'daki gibi
 * lisansın TAMAMINI (status, paused_at, revoked_at dahil) geri yazmaz.
 *
 * Bu, doğrulama (verify) isteklerinin (her uygulama açılışında/oturumda tetiklenir,
 * çok sık ve eşzamanlı olabilir) bir yönetici tarafından AYNI ANDA yapılan
 * iptal/dondurma işlemini ezmesini önler: bir doğrulama isteği biraz eski bir
 * lisans nesnesi okumuş olsa bile, sadece kendi ilgilendiği alanları yazdığı
 * için status/paused_at/revoked_at alanlarına asla dokunmaz.
 */
export async function recordLicenseUsage(
  licenseId: string,
  fields: {
    is_used: boolean;
    usage_count: number;
    first_used_at: string | null;
    last_used_at: string | null;
    last_machine_id?: string | null;
    app_version?: string | null;
  },
  logEntry: LicenseActivityLog,
  // Verilirse (az önce okunmuş kayıttaki logs) dizi son MAX_LOGS satıra kırpılarak yazılır. 4 Aralık 2026: sınırsız
  // büyüyen logs her yazmayı pahalılaştırıp ücretsiz günlük yazma kotasını doldurdu.
  previousLogs?: LicenseActivityLog[]
): Promise<void> {
  const MAX_LOGS = 50;
  const db = await getFirestoreDb();
  const docRef = doc(db, COLLECTIONS.LICENSES, licenseId);

  const updateData: Record<string, any> = {
    is_used: fields.is_used,
    usage_count: fields.usage_count,
    last_used_at: fields.last_used_at,
    logs: Array.isArray(previousLogs)
      ? [...previousLogs, logEntry].slice(-MAX_LOGS)
      : arrayUnion(logEntry),
    // Lisans tekrar bir istemci uygulamada dogrulandiginda (ör. yeniden yapistirildiginda)
    // "uygulamadan silindi" uyarisi kalkar.
    removed_from_app: false,
  };
  if (fields.first_used_at) updateData.first_used_at = fields.first_used_at;
  if (fields.last_machine_id !== undefined && fields.last_machine_id !== null) {
    updateData.last_machine_id = fields.last_machine_id;
  }
  if (fields.app_version !== undefined && fields.app_version !== null) {
    updateData.app_version = fields.app_version;
  }

  await updateDoc(docRef, updateData);

  // Cache'i de (best-effort) güncel tut
  if (cachedLicenses) {
    const idx = cachedLicenses.findIndex((l) => l.license_id === licenseId);
    if (idx >= 0) {
      cachedLicenses[idx] = {
        ...cachedLicenses[idx],
        is_used: fields.is_used,
        usage_count: fields.usage_count,
        last_used_at: fields.last_used_at,
        first_used_at: fields.first_used_at || cachedLicenses[idx].first_used_at,
        last_machine_id: fields.last_machine_id ?? cachedLicenses[idx].last_machine_id,
        app_version: fields.app_version ?? cachedLicenses[idx].app_version,
        removed_from_app: false,
        logs: [...(cachedLicenses[idx].logs || []), logEntry],
      };
    }
  }
}

/**
 * İstemci uygulama (democlub vb.) kullanıcısı "Lisansı Sil" dediğinde çağrılır.
 * Lisansı Lisansama veritabanından SİLMEZ — sadece "bu lisans bir istemci
 * uygulamadan kaldırıldı" bilgisini işaretler ki yönetici panelinde Kullanım
 * Durumu alanında bir uyarı görünsün. status/paused_at/revoked_at alanlarına
 * dokunmaz (recordLicenseUsage ile aynı hedefli güncelleme deseni).
 */
export async function markLicenseRemovedFromApp(
  licenseId: string,
  logEntry: LicenseActivityLog
): Promise<void> {
  const db = await getFirestoreDb();
  const docRef = doc(db, COLLECTIONS.LICENSES, licenseId);

  await updateDoc(docRef, {
    is_used: false,
    removed_from_app: true,
    removed_from_app_at: logEntry.timestamp,
    logs: arrayUnion(logEntry),
  });

  if (cachedLicenses) {
    const idx = cachedLicenses.findIndex((l) => l.license_id === licenseId);
    if (idx >= 0) {
      cachedLicenses[idx] = {
        ...cachedLicenses[idx],
        is_used: false,
        removed_from_app: true,
        removed_from_app_at: logEntry.timestamp,
        logs: [...(cachedLicenses[idx].logs || []), logEntry],
      };
    }
  }
}

/**
 * Genel amaçlı hedefli güncelleme: sadece verilen alanları (+ log kaydını)
 * yazar, lisansın geri kalanına (özellikle is_used/usage_count/last_used_at
 * gibi verify isteklerinin sıkça güncellediği alanlara) dokunmaz.
 *
 * PATCH /:id/status (revoke/pause/reactivate) ve /:id/extend gibi nadir
 * yönetici işlemleri de, tıpkı recordLicenseUsage gibi, artık TÜM lisans
 * nesnesini geri yazan saveLicense() yerine bunu kullanır. Aksi halde, tam bu
 * işlem sırasında gelen bir /api/v1/verify isteği kullanım bilgisini
 * güncellerken, bu işlemin okuduğu (bir anlık) eski nesne geri yazılıp o
 * güncellemeyi sessizce ezebilir - gerçekten yaşanan bir hataydı (bir
 * lisansta usage_count artmaya devam ederken is_used'ın false'a dönmesi).
 */
export async function updateLicenseFields(
  licenseId: string,
  fields: Record<string, any>,
  logEntry: LicenseActivityLog
): Promise<void> {
  const db = await getFirestoreDb();
  const docRef = doc(db, COLLECTIONS.LICENSES, licenseId);

  // NOT: arrayUnion(...) bir Firestore "sentinel" degeridir, sanitizeForFirestore
  // gibi genel bir recursive temizleyiciden GECIRILMEMELI (duz obje sanip
  // icini karistirir, sentinel'i bozar) - bu yuzden logs alani ayri eklenir.
  const updateData: Record<string, any> = {
    ...sanitizeForFirestore(fields),
    logs: arrayUnion(logEntry),
  };

  await updateDoc(docRef, updateData);

  if (cachedLicenses) {
    const idx = cachedLicenses.findIndex((l) => l.license_id === licenseId);
    if (idx >= 0) {
      cachedLicenses[idx] = {
        ...cachedLicenses[idx],
        ...fields,
        logs: [...(cachedLicenses[idx].logs || []), logEntry],
      };
    }
  }
}

export async function deleteLicense(licenseId: string): Promise<void> {
  const db = await getFirestoreDb();
  await deleteDoc(doc(db, COLLECTIONS.LICENSES, licenseId));

  if (cachedLicenses) {
    cachedLicenses = cachedLicenses.filter((l) => l.license_id !== licenseId);
  }
}

// ----------------------------------------------------
// 4. Activity Logs Helper
// ----------------------------------------------------
export function addLicenseLog(
  license: StoredLicense,
  action:
    | 'created'
    | 'extended'
    | 'paused'
    | 'unpaused'
    | 'revoked'
    | 'reactivated'
    | 'activated'
    | 'used'
    | 'reset_usage'
    | 'removed_from_app'
    | 'app_domain',
  description: string,
  details?: Record<string, any>
) {
  if (!license.logs) {
    license.logs = [];
  }
  license.logs.unshift({
    id: "log-" + crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    action,
    description,
    details,
  });
}

// ----------------------------------------------------
// 5. Cryptographic Signing & Verification Helpers
// ----------------------------------------------------
export async function signLicensePayload(payload: LicensePayload): Promise<string> {
  return signWithKey(payload, await getPrivateKeyPem());
}

export async function verifyLicenseKeyString(
  licenseKey: string,
  customPublicKeyPem?: string
): Promise<{
  valid: boolean;
  tampered: boolean;
  expired: boolean;
  message: string;
  payload: LicensePayload | null;
}> {
  // Açık anahtar try DIŞINDA alınır: veritabanı/bağlantı hatası "imza geçersiz" (tampered) sayılmamalı —
  // öyle sayılırsa /api/v1/verify geçerli lisanslara INVALID_SIGNATURE döner ve müşteri uygulamaları kilitlenir.
  // Hata yukarı iletilir; verify 500 döner, müşteri uygulaması "sunucuya ulaşılamadı" sayıp çevrimdışı devam eder.
  const publicKeyToUse = customPublicKeyPem || (await getPublicKeyPem());
  try {
    if (!licenseKey || !licenseKey.includes(".")) {
      return {
        valid: false,
        tampered: true,
        expired: false,
        message: "Geçersiz lisans formatı (Nokta ile ayrılmış Base64 payload ve imza gereklidir).",
        payload: null,
      };
    }

    const parts = licenseKey.trim().split(".");
    if (parts.length !== 2) {
      return {
        valid: false,
        tampered: true,
        expired: false,
        message: "Lisans anahtarı 2 parçadan (Payload + İmza) oluşmalıdır.",
        payload: null,
      };
    }

    const [payloadBase64, signatureBase64] = parts;
    const payloadString = Buffer.from(payloadBase64, "base64").toString("utf8");
    const signatureBuffer = Buffer.from(signatureBase64, "base64");

    let parsedPayload: LicensePayload;
    try {
      parsedPayload = JSON.parse(payloadString);
    } catch {
      return {
        valid: false,
        tampered: true,
        expired: false,
        message: "Lisans payload'u geçerli bir JSON verisi değil.",
        payload: null,
      };
    }

    const verify = crypto.createVerify("SHA256");
    verify.update(payloadString);
    verify.end();

    const isSignatureValid = verify.verify(publicKeyToUse, signatureBuffer);

    if (!isSignatureValid) {
      return {
        valid: false,
        tampered: true,
        expired: false,
        message:
          "Dijital imza doğrulanmadı! Lisans anahtarı değiştirilmiş, bozulmuş veya farklı bir anahtarla imzalanmış.",
        payload: parsedPayload,
      };
    }

    // Check expiration date
    const now = new Date();
    const expiresAt = new Date(parsedPayload.expires_at);

    if (now.getTime() > expiresAt.getTime()) {
      return {
        valid: false,
        tampered: false,
        expired: true,
        message: `Lisans süresi dolmuş (${expiresAt.toISOString()}). İmza geçerli fakat kullanım süresi sona erdi.`,
        payload: parsedPayload,
      };
    }

    return {
      valid: true,
      tampered: false,
      expired: false,
      message: "Lisans başarıyla doğrulandı. Dijital imza ve geçerlilik süresi onaylandı.",
      payload: parsedPayload,
    };
  } catch (err: any) {
    return {
      valid: false,
      tampered: true,
      expired: false,
      message: `Doğrulama hatası: ${err?.message || "Bilinmeyen hata"}`,
      payload: null,
    };
  }
}
