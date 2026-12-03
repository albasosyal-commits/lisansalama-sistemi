import React from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

/**
 * Yönetici hesabı artık sunucuda (Vercel ortam değişkenleri) tutulur; tarayıcıdan değiştirilemez.
 * Önceki sürümde şifre tarayıcının localStorage'ında tutuluyor ve JS paketindeki varsayılanla karşılaştırılıyordu.
 */
export const AccountSettingsView: React.FC = () => {
  const { username } = useAuth();

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="bg-white rounded-2xl border border-[#e2e8f0] shadow-sm p-5 flex items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-[#2563eb] text-white flex items-center justify-center shrink-0">
          <ShieldCheck size={18} />
        </div>
        <div>
          <div className="text-[11px] font-bold text-[#94a3b8] uppercase tracking-wider">Mevcut Yönetici Hesabı</div>
          <div className="font-black text-[#1e293b] text-sm">{username}</div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-[#e2e8f0] shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-[#e2e8f0] flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-blue-50 text-blue-600">
            <KeyRound size={16} />
          </div>
          <h3 className="font-bold text-[#1e293b] text-sm">Şifre / Kullanıcı Adı Değiştirme</h3>
        </div>
        <div className="p-5 text-sm text-[#475569] space-y-3">
          <p>
            Giriş bilgileri güvenlik nedeniyle sunucuda saklanır ve sunucuda doğrulanır; bu ekrandan değiştirilemez.
          </p>
          <p>
            Şifreyi değiştirmek için proje klasöründe <code className="px-1.5 py-0.5 rounded bg-[#f1f5f9] text-[#0f172a]">node scripts/admin-sifre.mjs</code> komutunu
            çalıştırın; yeni şifre Vercel'e yazılır ve yeniden yayınlanınca geçerli olur. Kullanıcı adı için Vercel'de
            <code className="px-1.5 py-0.5 rounded bg-[#f1f5f9] text-[#0f172a] ml-1">ADMIN_USERNAME</code> değişkeni kullanılır.
          </p>
          <p>Oturumlar 12 saat geçerlidir; süre dolunca giriş ekranı yeniden açılır.</p>
        </div>
      </div>
    </div>
  );
};
