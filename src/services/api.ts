/**
 * Panel ↔ sunucu veri katmanı.
 *
 * 3 Aralık 2026: Panel artık Firestore'a DOĞRUDAN erişmez; her şey /api uçlarından (oturumla) geçer. Önceden önce
 * tarayıcıdan Firestore okunup yazılıyor, sonuç "arka planda" Firestore'a geri yazılıyordu (write-through). Bu hem
 * Firestore'un herkese açık kalmasını gerektiriyordu hem de sunucunun bellek önbelleğindeki eski kayıtların
 * Firestore'daki yeni kayıtların üzerine yazılmasına yol açabiliyordu. Firestore kuralları artık yalnız sunucu
 * kullanıcısına izin verir (firestore.rules).
 */
import {
  CreateLicenseParams,
  KeyMetadata,
  Product,
  StoredLicense,
  SystemStatusResponse,
  VerificationResult,
} from '../types';
import { DEFAULT_KEY_METADATA } from '../data/defaultKeys';
import { normalizeAppDomain } from '../../server/appDomain';

const LOCAL_KEYS_CACHE_KEY = 'licensing_rsa_key_metadata_v1';

async function readJson(res: Response, fallbackMsg: string): Promise<any> {
  return res.json().catch(() => ({ message: fallbackMsg }));
}

const validPem = (k?: KeyMetadata | null) =>
  !!k?.publicKey && k.publicKey.startsWith('-----BEGIN PUBLIC KEY-----') && !k.publicKey.includes('...');

export const api = {
  async getStatus(): Promise<SystemStatusResponse> {
    try {
      const res = await fetch('/api/status');
      if (res.ok) return await res.json();
    } catch {
      // aşağıda boş istatistik
    }
    const key = await this.getKeys();
    return {
      success: true,
      stats: {
        totalProducts: 0,
        totalLicenses: 0,
        activeLicenses: 0,
        revokedLicenses: 0,
        expiredLicenses: 0,
        demoCount: 0,
        yearlyCount: 0,
        customCount: 0,
        usedCount: 0,
        unusedCount: 0,
      },
      keyInfo: {
        algorithm: key.algorithm || 'RSA-SHA256 (2048 bit)',
        fingerprint: key.fingerprint || 'SYSTEM-READY',
        created_at: key.created_at || new Date().toISOString(),
      },
    };
  },

  async getKeys(): Promise<KeyMetadata> {
    try {
      const res = await fetch('/api/keys');
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        const json = await res.json();
        if (validPem(json?.data)) {
          try { localStorage.setItem(LOCAL_KEYS_CACHE_KEY, JSON.stringify(json.data)); } catch { /* yok say */ }
          return json.data;
        }
      }
    } catch {
      // ağ hatası
    }
    try {
      const cached = localStorage.getItem(LOCAL_KEYS_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as KeyMetadata;
        if (validPem(parsed)) return parsed;
      }
    } catch {
      // yok say
    }
    return DEFAULT_KEY_METADATA;
  },

  async regenerateKeys(): Promise<{ message: string; data: KeyMetadata }> {
    const res = await fetch('/api/keys/regenerate', { method: 'POST' });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü.');
    if (!res.ok || !json?.data) throw new Error(json.message || 'Anahtar çifti yenilenemedi.');
    try { localStorage.setItem(LOCAL_KEYS_CACHE_KEY, JSON.stringify(json.data)); } catch { /* yok say */ }
    return json;
  },

  // ----------------------------------------------------
  // PRODUCTS
  // ----------------------------------------------------
  async getProducts(): Promise<Product[]> {
    const res = await fetch('/api/products');
    const json = await readJson(res, 'Ürünler okunamadı.');
    if (!res.ok) throw new Error(json.message || 'Ürünler okunamadı.');
    return json.data || [];
  },

  async createProduct(product: {
    name: string;
    productId: string;
    description?: string;
    version?: string;
    mobile_app?: boolean;
  }): Promise<Product> {
    const cleanProductId = product.productId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const newProduct: Product = {
      id: cleanProductId,
      name: product.name.trim(),
      productId: cleanProductId,
      description: product.description ? product.description.trim() : '',
      version: product.version ? product.version.trim() : '1.0.0',
      created_at: new Date().toISOString(),
      mobile_app: product.mobile_app === true,
    };
    const res = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newProduct),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü.');
    if (!res.ok) throw new Error(json.message || 'Ürün oluşturulamadı.');
    return json.data || newProduct;
  },

  async updateProductMobileApp(id: string, mobileApp: boolean): Promise<void> {
    const cleanId = id.trim().toLowerCase();
    const res = await fetch(`/api/products/${cleanId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobile_app: mobileApp }),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü.');
    if (!res.ok) throw new Error(json.message || 'Ürün güncellenemedi.');
  },

  async deleteProduct(id: string): Promise<void> {
    const cleanId = id.trim().toLowerCase();
    const res = await fetch(`/api/products/${cleanId}`, { method: 'DELETE' });
    if (!res.ok) {
      const json = await readJson(res, 'Ürün silinemedi.');
      throw new Error(json.message || 'Ürün silinemedi.');
    }
  },

  // ----------------------------------------------------
  // LICENSES
  // ----------------------------------------------------
  async getLicenses(filters?: {
    productId?: string;
    status?: string;
    type?: string;
    usage?: string;
    search?: string;
  }): Promise<StoredLicense[]> {
    const res = await fetch('/api/licenses');
    const json = await readJson(res, 'Lisanslar okunamadı.');
    if (!res.ok) throw new Error(json.message || 'Lisanslar okunamadı.');
    let list: StoredLicense[] = json.data || [];

    if (filters?.productId) {
      list = list.filter((l) => l.product_id === filters.productId);
    }
    if (filters?.status) {
      const now = new Date().getTime();
      list = list.filter((l) => {
        const isExpired = new Date(l.expires_at).getTime() <= now;
        if (filters.status === 'expired') {
          return isExpired && l.status !== 'revoked' && l.status !== 'paused';
        }
        if (filters.status === 'active') {
          return l.status === 'active' && !isExpired;
        }
        return l.status === filters.status;
      });
    }
    if (filters?.usage && filters.usage !== 'all') {
      if (filters.usage === 'used') {
        list = list.filter((l) => l.is_used === true);
      } else if (filters.usage === 'unused') {
        list = list.filter((l) => !l.is_used);
      }
    }
    if (filters?.type) {
      list = list.filter((l) => l.license_type === filters.type);
    }
    if (filters?.search) {
      const term = filters.search.toLowerCase();
      list = list.filter(
        (l) =>
          l.customer.toLowerCase().includes(term) ||
          l.license_id.toLowerCase().includes(term) ||
          l.raw_key.toLowerCase().includes(term) ||
          (l.machine_id && l.machine_id.toLowerCase().includes(term))
      );
    }
    return list;
  },

  async toggleLicenseUsage(
    id: string,
    action: 'mark_used' | 'reset_usage',
    details?: { machine_id?: string; app_version?: string }
  ): Promise<StoredLicense> {
    const res = await fetch(`/api/licenses/${id}/usage`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...details }),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü (JSON parse hatası).');
    if (!res.ok) throw new Error(json.message || 'Kullanım durumu güncellenemedi');
    return json.data;
  },

  async createLicense(params: CreateLicenseParams): Promise<{
    license: StoredLicense;
    payload: any;
    licenseKey: string;
  }> {
    const res = await fetch('/api/licenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü.');
    if (!res.ok) throw new Error(json.message || 'Lisans oluşturulamadı');
    return json.data;
  },

  async updateLicenseStatus(
    id: string,
    status: 'active' | 'revoked' | 'paused'
  ): Promise<StoredLicense> {
    const res = await fetch(`/api/licenses/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü (JSON parse hatası).');
    if (!res.ok) throw new Error(json.message || 'Lisans durumu güncellenemedi');
    return json.data;
  },

  /** Kurum adresini kaydeder/siler; kaydedilen (normalleştirilmiş) adresi ya da null döner. */
  async updateLicenseAppDomain(id: string, appDomain: string | null): Promise<string | null> {
    const isClear = !appDomain || !appDomain.trim();
    const clean = isClear ? null : normalizeAppDomain(appDomain);
    if (!isClear && !clean) {
      throw new Error('Geçersiz kurum adresi. Örnek: akcaysk.sosyalritim.com.tr');
    }
    const res = await fetch(`/api/licenses/${id}/app`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_domain: clean }),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü (JSON parse hatası).');
    if (!res.ok) throw new Error(json.message || 'Kurum adresi kaydedilemedi.');
    return clean;
  },

  async extendLicense(
    id: string,
    params: { extendDays?: number; customExpiresAt?: string }
  ): Promise<StoredLicense> {
    const res = await fetch(`/api/licenses/${id}/extend`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const json = await readJson(res, 'Sunucu geçersiz yanıt döndürdü (JSON parse hatası). Sunucunun çalıştığından emin olun.');
    if (!res.ok) throw new Error(json.message || 'Lisans süresi uzatılamadı');
    if (!json.data) throw new Error(json.message || 'Sunucu geçerli lisans verisi döndürmedi.');
    return json.data;
  },

  async deleteLicense(id: string): Promise<void> {
    const res = await fetch(`/api/licenses/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const json = await readJson(res, 'Lisans silinemedi.');
      throw new Error(json.message || 'Lisans silinemedi.');
    }
  },

  // ----------------------------------------------------
  // VERIFICATION
  // ----------------------------------------------------
  async verifyOffline(
    licenseKey: string,
    customPublicKey?: string,
    targetMachineId?: string
  ): Promise<VerificationResult> {
    const res = await fetch('/api/verify-offline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        license_key: licenseKey,
        custom_public_key: customPublicKey,
        target_machine_id: targetMachineId,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.message || 'Doğrulama işlemi başarısız');
    return json.result;
  },

  async verifyOnline(
    licenseKey: string,
    productId?: string,
    machineId?: string
  ): Promise<{
    valid: boolean;
    error?: string;
    message: string;
    status?: string;
    payload?: any;
    is_used?: boolean;
    usage_count?: number;
    first_used_at?: string;
    last_used_at?: string;
  }> {
    // Kullanım sayacını sunucunun kendisi günceller (api/v1/verify)
    const res = await fetch('/api/v1/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        license_key: licenseKey,
        product_id: productId,
        machine_id: machineId,
      }),
    });
    return res.json();
  },
};
