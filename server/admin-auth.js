// Administrator authentication, enforced on the server for every admin request:
// 1. The caller must present a Supabase Auth access token (existing DAVELYX login).
// 2. Supabase must confirm the token is valid (GET /auth/v1/user).
// 3. The session must be MFA-verified (aal2) unless explicitly disabled for local development.
// 4. The user id must be listed in siwes.admin_users.
import { AppError } from './errors.js';
import { bearerToken } from './http.js';

function jwtClaims(token) {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch { return {}; }
}

export async function requireAdmin(req, { db, supabaseUrl, supabaseAnonKey, requireMfa = true, fetchImpl = fetch }) {
  const token = bearerToken(req);
  if (!token) throw new AppError(401, 'ADMIN_AUTH', 'Please sign in as an administrator.');
  if (!supabaseUrl || !supabaseAnonKey) throw new AppError(503, 'NOT_CONFIGURED', 'Administrator sign-in is not configured.');

  let response;
  try {
    response = await fetchImpl(`${supabaseUrl}/auth/v1/user`, { headers: { Authorization: `Bearer ${token}`, apikey: supabaseAnonKey } });
  } catch {
    throw new AppError(503, 'AUTH_UNAVAILABLE', 'Sign-in service unavailable. Try again shortly.');
  }
  if (!response.ok) throw new AppError(401, 'ADMIN_AUTH', 'Your administrator session has expired. Please sign in again.');
  const user = await response.json();
  if (!user?.id) throw new AppError(401, 'ADMIN_AUTH', 'Please sign in as an administrator.');

  // The token was just validated by Supabase, so its claims can be trusted.
  if (requireMfa && jwtClaims(token).aal !== 'aal2') {
    throw new AppError(403, 'MFA_REQUIRED', 'Two-factor verification is required for the administrator dashboard.');
  }
  const { rows } = await db.query('select user_id, email from siwes.admin_users where user_id = $1', [user.id]);
  if (!rows.length) throw new AppError(403, 'NOT_ADMIN', 'This account is not an administrator.');
  return { id: user.id, email: rows[0].email };
}
