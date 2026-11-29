import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function dataDir(): string {
  const d = process.env.DATA_DIR || path.join(ROOT, 'data');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Carrega .env simples (KEY=VALUE) sem sobrescrever variáveis já definidas. */
export function loadEnv(file = path.join(ROOT, '.env')): void {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!m || line.trim().startsWith('#')) continue;
      if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* .env é opcional */ }
}

let _secret: string | null = null;
export function secret(): string {
  if (_secret) return _secret;
  if (process.env.SESSION_SECRET) { _secret = process.env.SESSION_SECRET; return _secret; }
  const f = path.join(dataDir(), '.secret');
  try { _secret = fs.readFileSync(f, 'utf8').trim(); }
  catch {
    _secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(f, _secret, { mode: 0o600 });
  }
  return _secret!;
}

export function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(9).toString('hex')}`;
}
export function now(): number { return Date.now(); }

// ---------- senhas (scrypt) ----------
export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  try {
    const [alg, saltHex, hashHex] = stored.split('$');
    if (alg !== 'scrypt') return false;
    const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
  } catch { return false; }
}

// ---------- criptografia de segredos guardados no banco ----------
/**
 * Credenciais de provedores (tokens do Mercado Pago, por exemplo) não ficam em
 * texto puro no banco: são cifradas com AES-256-GCM usando uma chave derivada
 * do segredo da instalação. Quem tiver só o arquivo .db não consegue usá-las.
 */
function cryptoKey(): Buffer {
  return crypto.createHash('sha256').update(`enc:${secret()}`).digest();
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cryptoKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${enc.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
}

export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  try {
    const [v, ivB, dataB, tagB] = stored.split('.');
    if (v !== 'v1') return null;
    const d = crypto.createDecipheriv('aes-256-gcm', cryptoKey(), Buffer.from(ivB, 'base64url'));
    d.setAuthTag(Buffer.from(tagB, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(dataB, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}

/** Mostra só o fim da credencial na interface (ex.: "••••••1a2b"). */
export function maskSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  return `••••••${value.slice(-4)}`;
}

/** Estado assinado para o OAuth (impede CSRF no retorno do provedor). */
export function signedState(payload: string, ttlMs = 15 * 60 * 1000): string {
  const exp = now() + ttlMs;
  const body = `${payload}.${exp}`;
  return `${Buffer.from(body).toString('base64url')}.${sign(body)}`;
}
export function verifySignedState(state: string): string | null {
  try {
    const [bodyB, sig] = state.split('.');
    const body = Buffer.from(bodyB, 'base64url').toString('utf8');
    const expect = sign(body);
    if (sig.length !== expect.length ||
      !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    const i = body.lastIndexOf('.');
    if (Number(body.slice(i + 1)) < now()) return null;
    return body.slice(0, i);
  } catch { return null; }
}

// ---------- assinatura HMAC (links temporários de documentos) ----------
export function sign(data: string): string {
  return crypto.createHmac('sha256', secret()).update(data).digest('hex').slice(0, 40);
}
export function signedDocUrl(docId: string, ttlMs = 10 * 60 * 1000): string {
  const e = now() + ttlMs;
  return `/files/doc/${docId}?e=${e}&s=${sign(`${docId}.${e}`)}`;
}
export function verifySignedDoc(docId: string, e: string, s: string): boolean {
  const exp = Number(e);
  if (!Number.isFinite(exp) || exp < now()) return false;
  const expect = sign(`${docId}.${exp}`);
  return s.length === expect.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expect));
}

// ---------- HTTP helpers ----------
export function json(res: ServerResponse, status: number, body: unknown): void {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/**
 * Lê o corpo JSON. Padrão: até 512 KB — rotas que recebem arquivos passam um
 * limite maior (e todas exigem login). Corpos grandes (> 1 MB) são lidos um
 * por vez no servidor inteiro: sem isso, poucas requisições de 30 MB
 * estouravam a memória da máquina (512 MB) e derrubavam o app.
 */
export const BODY_DEFAULT = 512 * 1024;
let _bigReads = 0;
const _bigQueue: (() => void)[] = [];
export async function readBody(req: IncomingMessage, limit = BODY_DEFAULT): Promise<any> {
  const buf = await readRawBody(req, limit);
  if (buf.length === 0) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new ApiError(400, 'JSON inválido.'); }
}

/** Corpo bruto (bytes), com o mesmo limite e a mesma fila dos envios grandes. */
export async function readRawBody(req: IncomingMessage, limit = BODY_DEFAULT): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    throw new ApiError(413, 'Corpo da requisição muito grande.');
  }
  const big = limit > 1024 * 1024;
  if (big) {
    if (_bigReads >= 1) {
      if (_bigQueue.length >= 20) { req.resume(); throw new ApiError(503, 'Muitos envios ao mesmo tempo. Tente de novo em instantes.'); }
      await new Promise<void>(r => _bigQueue.push(r));
    }
    _bigReads++;
  }
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) { req.resume(); throw new ApiError(413, 'Corpo da requisição muito grande.'); }
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  } finally {
    if (big) { _bigReads--; _bigQueue.shift()?.(); }
  }
}

export function parseCookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** No app publicado (sempre HTTPS) o cookie só viaja por conexão cifrada. */
function cookieSecure(): string {
  return process.env.APP_ENV === 'production' || process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
}
export function setSessionCookie(res: ServerResponse, token: string, maxAgeS = 30 * 24 * 3600): void {
  res.setHeader('Set-Cookie',
    `amt_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeS)}${cookieSecure()}`);
}
export function clearSessionCookie(res: ServerResponse): void {
  res.setHeader('Set-Cookie', `amt_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecure()}`);
}

// ---------- geodésia ----------
/** Distância em metros entre dois pontos (haversine). */
export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, toRad = (d: number) => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------- validações ----------
export function isValidEmail(s: unknown): s is string {
  return typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s) && s.length <= 160;
}
export function isValidCpf(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  const d = s.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}
export function reqStr(v: unknown, field: string, max = 300): string {
  if (typeof v !== 'string' || !v.trim()) throw new ApiError(400, `Campo obrigatório: ${field}.`);
  if (v.length > max) throw new ApiError(400, `Campo ${field} muito longo.`);
  return v.trim();
}
export function reqNum(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ApiError(400, `Campo numérico inválido: ${field}.`);
  return n;
}

// ---------- rate limiting simples (em memória) ----------
const buckets = new Map<string, { count: number; resetAt: number }>();
/**
 * O app roda atrás do proxy da hospedagem (Fly.io): a conexão vem do proxy,
 * não do celular. Com TRUST_PROXY=1 o IP real vem do cabeçalho do proxy
 * (Fly-Client-IP, que a Fly sempre reescreve). Sem isso o cabeçalho é
 * ignorado, porque qualquer cliente poderia forjá-lo.
 */
export function trustProxy(): boolean {
  return process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
}

/** IP real do cliente (usado nos limites de tentativas). */
export function clientIp(req: IncomingMessage): string {
  if (trustProxy()) {
    const fly = req.headers['fly-client-ip'];
    if (typeof fly === 'string' && fly.trim()) return fly.trim().slice(0, 64);
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      // o último endereço foi posto pelo proxy de confiança
      const parts = xff.split(',').map(x => x.trim()).filter(Boolean);
      if (parts.length) return parts[parts.length - 1].slice(0, 64);
    }
  }
  return (req.socket.remoteAddress || '0.0.0.0').replace('::ffff:', '');
}

/** A requisição chegou por HTTPS (direto ou pelo proxy de confiança)? */
export function isSecureRequest(req: IncomingMessage): boolean {
  if ((req.socket as any).encrypted) return true;
  if (trustProxy()) {
    return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

/** Já passou do limite? (só olha, não conta) */
export function rateExceeded(key: string, max: number): boolean {
  const b = buckets.get(key);
  return !!b && b.resetAt >= now() && b.count >= max;
}
/** Conta uma ocorrência (ex.: senha errada). */
export function rateHit(key: string, windowMs: number): void {
  const t = now();
  const b = buckets.get(key);
  if (!b || b.resetAt < t) buckets.set(key, { count: 1, resetAt: t + windowMs });
  else b.count++;
}
/** Remove contadores vencidos. */
export function pruneRateLimits(): void {
  const t = now();
  for (const [k, b] of buckets) if (b.resetAt < t) buckets.delete(k);
}

export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const t = now();
  const b = buckets.get(key);
  if (!b || b.resetAt < t) { buckets.set(key, { count: 1, resetAt: t + windowMs }); return true; }
  b.count++;
  return b.count <= max;
}

export function fmtCents(c: number): string {
  return (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
