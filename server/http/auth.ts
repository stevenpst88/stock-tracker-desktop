// 網頁版登入：單一使用者、密碼雜湊放環境變數、簽章 httpOnly cookie。
// 只用 node:crypto，不依賴外部套件。
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';

export const SESSION_COOKIE = 'st_session';
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
/** 簽章金鑰至少 32 字元（建議 `openssl rand -base64 48`） */
export const MIN_SECRET_LENGTH = 32;

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const b64u = (b: Buffer) => b.toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

// ── 密碼雜湊：scrypt$N$r$p$salt$hash（salt/hash 為 base64url） ──────────
const DEFAULT_N = 2 ** 15;
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const KEY_LEN = 32;

export async function hashPassword(password: string, n = DEFAULT_N, r = DEFAULT_R, p = DEFAULT_P): Promise<string> {
  if (!password) throw new Error('密碼不可為空');
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N: n, r, p, maxmem: 256 * n * r });
  return `scrypt$${n}$${r}$${p}$${b64u(salt)}$${b64u(key)}`;
}

export function isValidPasswordHash(stored: string | undefined): stored is string {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  return Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0 && Number.isInteger(r) && r > 0
    && Number.isInteger(p) && p > 0 && fromB64u(parts[4]).length >= 8 && fromB64u(parts[5]).length >= 16;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!isValidPasswordHash(stored)) return false;
  const [, nS, rS, pS, saltS, hashS] = stored.split('$');
  const n = Number(nS), r = Number(rS), p = Number(pS);
  const expected = fromB64u(hashS);
  const actual = await scrypt(String(password).normalize('NFKC'), fromB64u(saltS), expected.length, {
    N: n, r, p, maxmem: 256 * n * r,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ── 簽章資料：base64url(JSON).base64url(HMAC-SHA256) ──────────
function sign(data: string, secret: string): string {
  return b64u(createHmac('sha256', secret).update(data).digest());
}

/** 把物件簽章成 token（session cookie 與 OAuth 暫存 cookie 共用） */
export function signPayload(payload: object, secret: string): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${sign(body, secret)}`;
}

/** 驗證簽章並解出物件；簽章不符或格式錯誤回 null（不檢查到期，由呼叫端檢查） */
export function readSignedPayload<T>(token: string | undefined, secret: string): T | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const sig = fromB64u(token.slice(dot + 1));
  const expected = fromB64u(sign(body, secret));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const v = JSON.parse(fromB64u(body).toString('utf8')) as unknown;
    return v && typeof v === 'object' ? (v as T) : null;
  } catch {
    return null;
  }
}

// ── Session ───────────────────────────────────────────────
export interface SessionPayload {
  /** 簽發時間（秒） */
  iat: number;
  /** 到期時間（秒） */
  exp: number;
  /** 登入者：'password' 或 'google:<email>' */
  sub: string;
  /** 登入憑據指紋：密碼登入＝密碼雜湊指紋（換密碼即失效）；Google＝空字串（每次請求改查白名單） */
  pv: string;
}

export function passwordFingerprint(passwordHash: string): string {
  return b64u(createHash('sha256').update(passwordHash).digest()).slice(0, 16);
}

export function createSessionToken(secret: string, sub: string, pv: string, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  const payload: SessionPayload = { iat, exp: iat + SESSION_TTL_SECONDS, sub, pv };
  return signPayload(payload, secret);
}

/** 驗簽章＋到期；身分是否仍有效（密碼沒換、Email 仍在白名單）由呼叫端判斷 */
export function readSessionToken(token: string | undefined, secret: string, nowMs = Date.now()): SessionPayload | null {
  const p = readSignedPayload<SessionPayload>(token, secret);
  if (!p || typeof p.exp !== 'number' || p.exp * 1000 <= nowMs) return null;
  if (typeof p.sub !== 'string' || typeof p.pv !== 'string') return null;
  return p;
}

// ── Cookie ──────────────────────────────────────────────
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (!k || k in out) continue;
    try {
      out[k] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      out[k] = part.slice(eq + 1).trim();
    }
  }
  return out;
}

export function sessionCookie(token: string, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${SESSION_TTL_SECONDS}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}
