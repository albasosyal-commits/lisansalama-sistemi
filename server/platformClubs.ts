import { mergePlatformClubs, type ApprovedClub } from './appDomain.js';

// Çok firmalı platformun (ritimsporclub süper admin) herkese açık firma listesi. Süper adminde açılan firmalar
// lisans kaydı gerekmeden mobil uygulamanın kurum listesine girer. Ulaşılamazsa yalnız lisans listesi döner.
const DEFAULT_URL = 'https://ritimsporclub.sosyalritim.com.tr/api/platform/mobilFirmalar';

export async function withPlatformClubs(licensed: ApprovedClub[], timeoutMs = 2500): Promise<ApprovedClub[]> {
  const url = String(process.env.PLATFORM_CLUBS_URL ?? DEFAULT_URL).trim();
  if (!url || url === 'off') return licensed;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return mergePlatformClubs(licensed, await r.json());
  } catch (err: any) {
    console.warn('Platform firma listesi alınamadı:', err?.message || err);
    return licensed;
  }
}
