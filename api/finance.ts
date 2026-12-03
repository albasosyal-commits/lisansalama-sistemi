import type { IncomingMessage, ServerResponse } from 'http';
import { requireAdmin } from '../server/auth.js';
import { addFinance, deleteFinance, getAllFinance, isFinanceKind, updateFinance } from '../server/finance.js';

// GET  /api/finance                                   -> { periods, payments, expenses }
// POST /api/finance { op: 'add'|'update'|'delete', kind: 'periods'|'payments'|'expenses', id?, data? }
// Yalnız oturumlu yönetici.
export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (!requireAdmin(req, res)) return;

  try {
    if (req.method === 'GET') {
      res.statusCode = 200;
      res.end(JSON.stringify({ success: true, data: await getAllFinance() }));
      return;
    }
    if (req.method === 'POST') {
      const { op, kind, id, data } = req.body || {};
      if (!isFinanceKind(kind)) {
        res.statusCode = 400;
        res.end(JSON.stringify({ success: false, message: 'Geçersiz finans türü.' }));
        return;
      }
      if (op === 'add') {
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true, data: await addFinance(kind, data || {}) }));
        return;
      }
      if ((op === 'update' || op === 'delete') && typeof id === 'string' && id) {
        if (op === 'update') await updateFinance(kind, id, data || {});
        else await deleteFinance(kind, id);
        res.statusCode = 200;
        res.end(JSON.stringify({ success: true }));
        return;
      }
      res.statusCode = 400;
      res.end(JSON.stringify({ success: false, message: 'Geçersiz işlem.' }));
      return;
    }
    res.statusCode = 405;
    res.end(JSON.stringify({ success: false, message: 'Method not allowed' }));
  } catch (err: any) {
    res.statusCode = 500;
    res.end(JSON.stringify({ success: false, message: err?.message || 'Finans işlemi başarısız.' }));
  }
}
