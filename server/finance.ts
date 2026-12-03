/**
 * Finans kayıtları (dönem ücretleri, ödemeler, giderler) — sunucu tarafı.
 * Panel bunlara önceden tarayıcıdan doğrudan Firestore ile erişiyordu; Firestore kuralları kapatıldığı için
 * artık /api/finance (yalnız yönetici) üzerinden gelir.
 */
import { addDoc, collection, deleteDoc, doc, getDocs, updateDoc } from 'firebase/firestore';
import { getFirestoreDb } from './firebaseAdmin.js';

export const FINANCE_COLLECTIONS = {
  periods: 'finance_periods',
  payments: 'finance_payments',
  expenses: 'finance_expenses',
} as const;
export type FinanceKind = keyof typeof FINANCE_COLLECTIONS;

export const isFinanceKind = (k: any): k is FinanceKind =>
  typeof k === 'string' && Object.prototype.hasOwnProperty.call(FINANCE_COLLECTIONS, k);

function clean<T extends Record<string, any>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj || {}).filter(([k, v]) => v !== undefined && k !== 'id')) as T;
}

export async function getAllFinance() {
  const db = await getFirestoreDb();
  const read = async (col: string) =>
    (await getDocs(collection(db, col))).docs.map((d) => ({ ...(d.data() as any), id: d.id }));
  const [periods, payments, expenses] = await Promise.all([
    read(FINANCE_COLLECTIONS.periods),
    read(FINANCE_COLLECTIONS.payments),
    read(FINANCE_COLLECTIONS.expenses),
  ]);
  return { periods, payments, expenses };
}

export async function addFinance(kind: FinanceKind, data: Record<string, any>) {
  const db = await getFirestoreDb();
  const body = clean(data);
  const ref = await addDoc(collection(db, FINANCE_COLLECTIONS[kind]), body);
  return { ...body, id: ref.id };
}

export async function updateFinance(kind: FinanceKind, id: string, data: Record<string, any>) {
  const db = await getFirestoreDb();
  await updateDoc(doc(db, FINANCE_COLLECTIONS[kind], id), clean(data));
}

export async function deleteFinance(kind: FinanceKind, id: string) {
  const db = await getFirestoreDb();
  await deleteDoc(doc(db, FINANCE_COLLECTIONS[kind], id));
}
