/**
 * Yönetici oturum anahtarı (sunucunun /api/auth ucundan alınır, 12 saat geçerli).
 * Aynı kökene giden tüm /api isteklerine `Authorization: Bearer` başlığı olarak eklenir; sunucu 401 dönerse
 * oturum düşürülür ve giriş ekranı açılır.
 */
const TOKEN_KEY = 'lisansama_session_v2';
const USER_KEY = 'lisansama_session_user_v2';
export const AUTH_EXPIRED_EVENT = 'lisansama:auth-expired';

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function getSessionUser(): string | null {
  try { return localStorage.getItem(USER_KEY); } catch { return null; }
}
export function setSession(token: string, username: string) {
  try { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, username); } catch { /* yok say */ }
}
export function clearSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    // Eski, yalnız tarayıcıda tutulan giriş bilgileri (artık kullanılmıyor)
    localStorage.removeItem('lisansama_auth_v1');
    localStorage.removeItem('lisansama_password_v1');
  } catch { /* yok say */ }
}

let installed = false;
export function installAuthFetch() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let path = '';
    try { const u = new URL(url, window.location.origin); if (u.origin === window.location.origin) path = u.pathname; } catch { /* yok say */ }
    const isApi = path.startsWith('/api/');
    const token = getToken();
    if (isApi && token && path !== '/api/auth') {
      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      init = { ...init, headers };
    }
    const res = await orig(input as any, init);
    if (isApi && res.status === 401 && path !== '/api/auth' && token) {
      clearSession();
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
    return res;
  };
}
