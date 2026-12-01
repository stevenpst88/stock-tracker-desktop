// Google 帳號登入（OpenID Connect，授權碼流程＋PKCE）。
// 只要 openid / email 兩個範圍；登入後只認白名單內、已驗證的 Email。
import { createHash, randomBytes } from 'node:crypto';
import { readSignedPayload, signPayload } from './auth.ts';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

/** OAuth 進行中的暫存 cookie（state / PKCE verifier / nonce），10 分鐘內有效 */
export const OAUTH_COOKIE = 'st_oauth';
export const OAUTH_COOKIE_PATH = '/api/auth/google';
const OAUTH_TTL_SECONDS = 10 * 60;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** 小寫 Email 白名單 */
  allowedEmails: string[];
}

export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? '').split(/[,\s]+/).map(e => e.trim().toLowerCase()).filter(e => /^[^@\s]+@[^@\s]+$/.test(e));
}

export function isAllowedEmail(cfg: GoogleConfig, email: string): boolean {
  return cfg.allowedEmails.includes(email.trim().toLowerCase());
}

const b64u = (b: Buffer) => b.toString('base64url');

interface OAuthState {
  state: string;
  verifier: string;
  nonce: string;
  exp: number;
}

export function oauthCookie(value: string, secure: boolean, maxAge = OAUTH_TTL_SECONDS): string {
  return [
    `${OAUTH_COOKIE}=${value}`,
    `Path=${OAUTH_COOKIE_PATH}`,
    'HttpOnly',
    // 從 Google 導回來是跨站的頂層 GET 導覽，Lax 才會帶上這個 cookie
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

/** 產生導向 Google 的網址與要放進 cookie 的簽章暫存資料 */
export function beginGoogleLogin(cfg: GoogleConfig, redirectUri: string, secret: string, nowMs = Date.now()): { url: string; cookieValue: string } {
  const state = b64u(randomBytes(24));
  const verifier = b64u(randomBytes(48));
  const nonce = b64u(randomBytes(24));
  const challenge = b64u(createHash('sha256').update(verifier).digest());
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email',
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  const payload: OAuthState = { state, verifier, nonce, exp: Math.floor(nowMs / 1000) + OAUTH_TTL_SECONDS };
  return { url: `${GOOGLE_AUTH_URL}?${params.toString()}`, cookieValue: signPayload(payload, secret) };
}

export class GoogleLoginError extends Error {
  /** 給前端顯示用的代碼（不含細節） */
  readonly code: 'state' | 'denied' | 'exchange' | 'token' | 'not_allowed';
  constructor(code: GoogleLoginError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const parts = jwt.split('.');
  if (parts.length !== 3) throw new GoogleLoginError('token', 'id_token 格式錯誤');
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new GoogleLoginError('token', 'id_token 內容無法解析');
  }
}

/**
 * 處理 Google 導回：驗 state（對照簽章 cookie）→ 用授權碼＋PKCE verifier 向 Google token endpoint 換 id_token
 * → 檢查 iss / aud / exp / nonce / email_verified → Email 必須在白名單。成功回傳小寫 Email。
 *
 * id_token 是伺服器直接經 TLS 向 Google token endpoint 取得（並附 client secret），依 OpenID Connect Core 3.1.3.7
 * 可不另驗 JWT 簽章；其餘欄位仍逐一檢查。
 */
export async function finishGoogleLogin(opts: {
  cfg: GoogleConfig;
  redirectUri: string;
  secret: string;
  query: URLSearchParams;
  cookieValue: string | undefined;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const now = opts.nowMs ?? Date.now();
  const q = opts.query;
  if (q.get('error')) throw new GoogleLoginError('denied', `Google 回傳錯誤：${q.get('error')}`);

  const saved = readSignedPayload<OAuthState>(opts.cookieValue, opts.secret);
  const state = q.get('state');
  const code = q.get('code');
  if (!saved || typeof saved.exp !== 'number' || saved.exp * 1000 <= now || !state || state !== saved.state || !code) {
    throw new GoogleLoginError('state', '登入流程已過期或不一致，請重新登入');
  }

  const f = opts.fetchImpl ?? fetch;
  let tokenRes: Response;
  try {
    tokenRes = await f(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: opts.cfg.clientId,
        client_secret: opts.cfg.clientSecret,
        redirect_uri: opts.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: saved.verifier,
      }).toString(),
    });
  } catch (e) {
    throw new GoogleLoginError('exchange', `無法連線到 Google：${(e as Error).message}`);
  }
  const body = await tokenRes.json().catch(() => null) as { id_token?: unknown; error?: unknown; error_description?: unknown } | null;
  if (!tokenRes.ok || !body || typeof body.id_token !== 'string') {
    throw new GoogleLoginError('exchange', `Google 換發 token 失敗（HTTP ${tokenRes.status} ${String(body?.error ?? '')} ${String(body?.error_description ?? '')}）`.trim());
  }

  const claims = decodeJwtPayload(body.id_token);
  if (!GOOGLE_ISSUERS.includes(String(claims.iss))) throw new GoogleLoginError('token', 'id_token iss 不符');
  const aud = claims.aud;
  if (!(aud === opts.cfg.clientId || (Array.isArray(aud) && aud.includes(opts.cfg.clientId)))) {
    throw new GoogleLoginError('token', 'id_token aud 不符');
  }
  if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now - 60_000) throw new GoogleLoginError('token', 'id_token 已過期');
  if (claims.nonce !== saved.nonce) throw new GoogleLoginError('token', 'id_token nonce 不符');
  const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : '';
  if (!email || claims.email_verified !== true) throw new GoogleLoginError('token', 'Google 帳號沒有已驗證的 Email');
  if (!isAllowedEmail(opts.cfg, email)) throw new GoogleLoginError('not_allowed', `帳號不在允許清單：${email}`);
  return email;
}
