/**
 * Finans verisi — /api/finance (yalnız yönetici) üzerinden. Önceden tarayıcıdan doğrudan Firestore'a
 * erişiliyordu; Firestore kuralları kapatıldığı için sunucuya taşındı. Canlı dinleme yerine: her değişiklikten
 * hemen sonra ve 20 saniyede bir yenileme.
 */
import type { FinanceExpense, FinancePayment, FinancePeriod } from '../types/finance';

export { fetchFxRate } from './fxRate';

export const FINANCE_COLLECTIONS = {
  periods: 'finance_periods',
  payments: 'finance_payments',
  expenses: 'finance_expenses',
} as const;

type Kind = 'periods' | 'payments' | 'expenses';

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

async function call(op: 'add' | 'update' | 'delete', kind: Kind, id?: string, data?: Record<string, any>) {
  const res = await fetch('/api/finance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op, kind, id, data }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || 'Finans işlemi başarısız.');
  changed();
  return json.data;
}

async function fetchAll(): Promise<FinanceData> {
  const res = await fetch('/api/finance');
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || 'Finans verisi okunamadı.');
  return json.data as FinanceData;
}

const now = () => new Date().toISOString();

export const financeApi = {
  addPeriod(p: Omit<FinancePeriod, 'id' | 'created_at' | 'updated_at'>): Promise<FinancePeriod> {
    const ts = now();
    return call('add', 'periods', undefined, { ...p, created_at: ts, updated_at: ts });
  },
  async updatePeriod(id: string, p: Partial<FinancePeriod>): Promise<void> {
    await call('update', 'periods', id, { ...p, updated_at: now() });
  },
  async deletePeriod(id: string): Promise<void> {
    await call('delete', 'periods', id);
  },
  async getPeriodsForLicense(licenseId: string): Promise<FinancePeriod[]> {
    const all = await fetchAll();
    return all.periods.filter((p) => p.license_id === licenseId);
  },

  addPayment(p: Omit<FinancePayment, 'id' | 'created_at'>): Promise<FinancePayment> {
    return call('add', 'payments', undefined, { ...p, created_at: now() });
  },
  async updatePayment(id: string, p: Partial<FinancePayment>): Promise<void> {
    await call('update', 'payments', id, p);
  },
  async deletePayment(id: string): Promise<void> {
    await call('delete', 'payments', id);
  },

  addExpense(e: Omit<FinanceExpense, 'id' | 'created_at'>): Promise<FinanceExpense> {
    return call('add', 'expenses', undefined, { ...e, created_at: now() });
  },
  async updateExpense(id: string, e: Partial<FinanceExpense>): Promise<void> {
    await call('update', 'expenses', id, e);
  },
  async deleteExpense(id: string): Promise<void> {
    await call('delete', 'expenses', id);
  },
};

export interface FinanceData {
  periods: FinancePeriod[];
  payments: FinancePayment[];
  expenses: FinanceExpense[];
}

/** Finans verisini yükler; her değişiklikte ve 20 sn'de bir yeniler. Dönen fonksiyon aboneliği kapatır. */
export function subscribeFinance(cb: (d: FinanceData) => void, onError: (e: Error) => void): () => void {
  let alive = true;
  const load = () => {
    fetchAll().then((d) => { if (alive) cb(d); }).catch((e) => { if (alive) onError(e); });
  };
  load();
  listeners.add(load);
  const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 20000);
  return () => { alive = false; listeners.delete(load); clearInterval(timer); };
}
