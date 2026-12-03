import type { IncomingMessage, ServerResponse } from 'http';
import { handleLogin, verifyToken } from '../server/auth.js';

// POST /api/auth           { username, password } -> { token, expiresAt }
// GET  /api/auth           Authorization: Bearer <token> -> oturum geçerli mi
export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'POST') {
    await handleLogin(req, res);
    return;
  }
  if (req.method === 'GET') {
    const h = req.headers['authorization'];
    const v = (Array.isArray(h) ? h[0] : h) || '';
    const user = verifyToken(v.replace(/^Bearer\s+/i, '').trim());
    res.statusCode = user ? 200 : 401;
    res.end(JSON.stringify({ success: !!user, username: user }));
    return;
  }
  res.statusCode = 405;
  res.end(JSON.stringify({ success: false, message: 'Method not allowed' }));
}
