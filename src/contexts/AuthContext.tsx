import React, { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { AUTH_EXPIRED_EVENT, clearSession, getSessionUser, getToken, installAuthFetch, setSession } from '../services/authToken';

/**
 * Yönetici girişi SUNUCUDA doğrulanır (POST /api/auth → server/auth.ts). Önceden kullanıcı adı/şifre tarayıcıda,
 * JS paketinin içinde karşılaştırılıyordu ve /api uçları kimlik sormuyordu. Şifre artık Vercel ortam
 * değişkeninde (ADMIN_PASSWORD_HASH) durur; değiştirmek için `node scripts/admin-sifre.mjs`.
 */
installAuthFetch();

interface AuthContextType {
  isAuthenticated: boolean;
  username: string;
  login: (username: string, password: string) => Promise<{ ok: boolean; message?: string }>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => !!getToken());
  const [username, setUsername] = useState<string>(() => getSessionUser() || '');

  useEffect(() => {
    const onExpired = () => { setIsAuthenticated(false); setUsername(''); };
    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    // Açılışta kayıtlı oturum hâlâ geçerli mi?
    if (getToken()) {
      fetch('/api/auth').then(r => { if (r.status === 401) { clearSession(); onExpired(); } }).catch(() => { /* çevrimdışı: dokunma */ });
    }
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
  }, []);

  const login = async (usernameInput: string, password: string) => {
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: usernameInput.trim(), password }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.token) {
        setSession(json.token, json.username || usernameInput.trim());
        setUsername(json.username || usernameInput.trim());
        setIsAuthenticated(true);
        return { ok: true };
      }
      return { ok: false, message: json?.message || 'Giriş yapılamadı.' };
    } catch {
      return { ok: false, message: 'Sunucuya ulaşılamadı.' };
    }
  };

  const logout = () => {
    clearSession();
    setIsAuthenticated(false);
    setUsername('');
  };

  return (
    <AuthContext.Provider value={{ isAuthenticated, username, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
