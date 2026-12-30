import crypto from 'node:crypto';
import { db, getSetting } from './db.ts';
import {
  ApiError, hashPassword, verifyPassword, id, now, json, readBody, rateExceeded, rateHit,
  isValidEmail, isValidCpf, reqStr, rateLimit, setSessionCookie, clearSessionCookie,
} from './util.ts';
import { termsOk, recordTermsAcceptance, TERMS_VERSION } from './account.ts';
import { route, type Route, type SessionUser } from './router.ts';
import { notify, notifyAdmins } from './notify.ts';
import { recordLoginDevice } from './notify-events.ts';
import { photoUrl, photoMaxBytes, setProfilePhotoFromDataUrl, removeProfilePhoto, afterPhotoChange, validatePhoto } from './photos.ts';
import { bumpMetric } from './metrics.ts';

/** Corpo com foto em data URL (base64 ≈ +37%) cabe no limite configurado. */
const photoBodyLimit = () => Math.ceil(photoMaxBytes() * 1.4) + 64 * 1024;

const SESSION_TTL = 30 * 24 * 3600 * 1000;
/** A central tem acesso a dados de todos: sessão de 12 h. */
const ADMIN_SESSION_TTL = 12 * 3600 * 1000;
export function sessionTtl(role: string): number { return role === 'admin' ? ADMIN_SESSION_TTL : SESSION_TTL; }

export function createSession(userId: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, now(), now() + sessionTtl(
      (db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as any)?.role || ''));
  return token;
}

export function userFromToken(token: string | undefined): SessionUser | null {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.id, u.role, u.name, u.email, u.phone, u.cpf, u.photo_id, u.blocked
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`).get(token, now()) as any;
  return row ? { ...row, photo: photoUrl(row.photo_id) } : null;
}

function publicUser(u: SessionUser): object {
  const pid = (u as any).photo_id;
  return { id: u.id, role: u.role, name: u.name, email: u.email, phone: u.phone,
    photo: pid !== undefined ? photoUrl(pid) : (u.photo ?? null) };
}

async function loginUser(req: any, res: any, u: any): Promise<void> {
  if (u.blocked) throw new ApiError(403, `Conta bloqueada. ${u.blocked_reason || 'Fale com o suporte.'}`);
  try { recordLoginDevice(u.id, String(req.headers['user-agent'] || '')); } catch (e: any) { console.error('[aparelho]', e?.message); }
  const token = createSession(u.id);
  setSessionCookie(res, token, sessionTtl(u.role) / 1000);
  json(res, 200, { ok: true, user: publicUser(u) });
}


/** Motivo curto do erro de cadastro, para o funil (sem dados da pessoa). */
function signupErrorReason(e: any): string {
  const m = String(e?.message || '');
  if (e?.status === 429) return 'limite';
  if (e?.status === 409) return 'email_existente';
  if (e?.status === 415 || /foto|imagem/i.test(m)) return 'foto';
  if (/senha/i.test(m) && /8/.test(m)) return 'senha_curta';
  if (/e-mail inválido/i.test(m)) return 'email_invalido';
  if (/CPF/.test(m)) return 'cpf_invalido';
  if (/Termos/.test(m)) return 'termos';
  if (e?.status === 400) return 'campos';
  return 'outro';
}

async function registerAccount(req: any, res: any, ip: string) {
  if (!rateLimit(`reg:${ip}`, 20, 10 * 60_000)) throw new ApiError(429, 'Muitas tentativas. Aguarde alguns minutos.');
  const b = await readBody(req, photoBodyLimit());   // pode trazer a foto de perfil
  const roleIn = b.role === 'driver' ? 'driver' : 'passenger';
  const name = reqStr(b.name, 'nome', 120);
  const phone = reqStr(b.phone, 'telefone', 25);
  const password = reqStr(b.password, 'senha', 200);
  if (password.length < 8) throw new ApiError(400, 'A senha deve ter pelo menos 8 caracteres.');
  if (!isValidEmail(b.email)) throw new ApiError(400, 'E-mail inválido.');
  if (b.cpf !== undefined && b.cpf !== '' && !isValidCpf(b.cpf)) throw new ApiError(400, 'CPF inválido.');
  if (b.accept_terms !== true) {
    throw new ApiError(400, 'Para criar a conta, leia e aceite os Termos de Uso e a Política de Privacidade.');
  }

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(b.email) as any;
  if (exists) throw new ApiError(409, 'Já existe uma conta com este e-mail.');

  // foto opcional: conferida ANTES de criar a conta
  const photoIn = typeof b.photo === 'string' && b.photo ? b.photo : null;
  if (photoIn) {
    const m = /^data:(image\/[a-z]+);base64,([a-z0-9+/=\s]+)$/i.exec(photoIn);
    if (!m) throw new ApiError(415, 'Formato não aceito. Envie uma foto JPG, PNG ou WebP.');
    validatePhoto(Buffer.from(m[2], 'base64'), m[1].toLowerCase());
  }

  const uid = id('usr');
  db.prepare(`INSERT INTO users (id, role, name, email, phone, cpf, password_hash, photo, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
    .run(uid, roleIn, name, b.email, phone, b.cpf ? String(b.cpf).replace(/\D/g, '') : null,
      hashPassword(password), now());
  recordTermsAcceptance(uid);
  const photo = photoIn ? setProfilePhotoFromDataUrl(uid, photoIn).url : null;

  if (roleIn === 'passenger') notifyAdmins('new_passenger', 'Novo passageiro cadastrado', `${name} (${b.email})`);
  try { recordLoginDevice(uid, String(req.headers['user-agent'] || '')); } catch { /* só registro */ }
  notify(uid, 'welcome', 'Bem-vindo(a) à VAIRO!', roleIn === 'driver'
    ? 'Complete seu cadastro de mototaxista para começar a receber corridas.'
    : 'Peça sua primeira corrida: informe para onde vai e veja o preço antes de confirmar.');
  const token = createSession(uid);
  setSessionCookie(res, token);
  bumpMetric(roleIn === 'driver' ? 'cadastro_ok_motorista' : 'cadastro_ok_passageiro', String(req.headers['user-agent'] || ''));
  json(res, 201, { ok: true, user: { id: uid, role: roleIn, name, email: b.email, phone, photo } });
}

export const authRoutes: Route[] = [

  route('POST /api/auth/register', null, async ({ req, res, ip }) => {
    // conta o resultado do cadastro no funil anônimo (central → Instalações)
    const ua = String(req.headers['user-agent'] || '');
    try { await registerAccount(req, res, ip); }
    catch (e: any) { bumpMetric(`cadastro_erro_${signupErrorReason(e)}`, ua); throw e; }
  }),

  /**
   * Login. Só as tentativas ERRADAS contam: 20 por IP e 8 por conta a cada
   * 15 minutos. Quem acerta a senha nunca é barrado por causa dos outros.
   */
  route('POST /api/auth/login', null, async ({ req, res, ip }) => {
    const b = await readBody(req);
    const email = reqStr(b.email, 'e-mail', 160);
    const password = reqStr(b.password, 'senha', 200);
    const ipKey = `loginfail-ip:${ip}`, accKey = `loginfail-acc:${email.toLowerCase()}`;
    if (rateExceeded(ipKey, 20) || rateExceeded(accKey, 8)) {
      throw new ApiError(429, 'Muitas tentativas com senha errada. Aguarde 15 minutos ou use "Esqueci minha senha".');
    }
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (!u || !verifyPassword(password, u.password_hash)) {
      rateHit(ipKey, 15 * 60_000);
      rateHit(accKey, 15 * 60_000);
      throw new ApiError(401, 'E-mail ou senha incorretos.');
    }
    await loginUser(req, res, u);
  }),

  // Login com Google (Google Identity Services). Requer GOOGLE_CLIENT_ID no .env.
  route('POST /api/auth/google', null, async ({ req, res, ip }) => {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new ApiError(501,
        'Login com Google ainda não configurado. Use e-mail e senha, ou configure GOOGLE_CLIENT_ID (ver README).');
    }
    if (!rateLimit(`glogin:${ip}`, 25, 10 * 60_000)) throw new ApiError(429, 'Muitas tentativas.');
    const b = await readBody(req);
    const credential = reqStr(b.credential, 'credential', 4000);
    const r = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
      { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new ApiError(401, 'Credencial Google inválida.');
    const info: any = await r.json();
    if (info.aud !== clientId || info.email_verified !== 'true' || !isValidEmail(info.email)) {
      throw new ApiError(401, 'Credencial Google não aceita.');
    }
    let u = db.prepare('SELECT * FROM users WHERE email = ?').get(info.email) as any;
    if (!u) {
      const uid = id('usr');
      const roleIn = b.role === 'driver' ? 'driver' : 'passenger';
      db.prepare(`INSERT INTO users (id, role, name, email, phone, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(uid, roleIn, info.name || info.email.split('@')[0], info.email, null,
          hashPassword(crypto.randomBytes(24).toString('hex')), now());
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as any;
      if (roleIn === 'passenger') notifyAdmins('new_passenger', 'Novo passageiro (Google)', info.email);
      notify(uid, 'welcome', 'Bem-vindo(a) à VAIRO!', roleIn === 'driver'
        ? 'Complete seu cadastro de mototaxista para começar a receber corridas.'
        : 'Peça sua primeira corrida: informe para onde vai e veja o preço antes de confirmar.');
    }
    await loginUser(req, res, u);
  }),

  route('POST /api/auth/logout', 'any', async ({ req, res }) => {
    const { parseCookies } = await import('./util.ts');
    const token = parseCookies(req)['amt_session'];
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    clearSessionCookie(res);
    json(res, 200, { ok: true });
  }),

  route('GET /api/me', 'any', ({ res, user }) => {
    const unread = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read = 0')
      .get(user!.id) as any;
    let driver: any = null;
    if (user!.role === 'driver') {
      driver = db.prepare(`SELECT status, online, moto_plate, moto_brand, moto_model, moto_year,
        moto_color, submitted_at, deadline_at, review_reason, rating_sum, rating_count, rides_count
        FROM drivers WHERE user_id = ?`).get(user!.id) ?? null;
    }
    const extra = db.prepare('SELECT terms_version FROM users WHERE id = ?').get(user!.id) as any;
    const del = db.prepare(`SELECT created_at FROM account_deletion_requests
      WHERE user_id = ? AND status = 'pendente'`).get(user!.id) as any;
    json(res, 200, {
      user: publicUser(user!), driver, unread: unread.c,
      terms_ok: termsOk({ role: user!.role, terms_version: extra?.terms_version }),
      terms_version: TERMS_VERSION,
      deletion_requested_at: del?.created_at ?? null,
    });
  }),

  route('PATCH /api/me', 'any', async ({ req, res, user }) => {
    const b = await readBody(req, photoBodyLimit());
    const name = b.name !== undefined ? reqStr(b.name, 'nome', 120) : user!.name;
    const phone = b.phone !== undefined ? reqStr(b.phone, 'telefone', 25) : user!.phone;
    // foto: o app usa PUT/DELETE /api/me/photo; aqui fica a compatibilidade
    // com o cadastro do mototaxista (data URL), gravada em arquivo
    let photoChanged = false;
    if (b.photo !== undefined) {
      if (typeof b.photo === 'string' && b.photo) photoChanged = !setProfilePhotoFromDataUrl(user!.id, b.photo).reused;
      else photoChanged = removeProfilePhoto(user!.id);
      if (photoChanged) afterPhotoChange(user!.id, 'Sua foto de perfil foi alterada');
    }
    db.prepare('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, phone, user!.id);
    const changed = [name !== user!.name && 'nome', phone !== user!.phone && 'telefone'].filter(Boolean);
    if (changed.length) {
      notify(user!.id, 'profile_updated', 'Seus dados foram alterados',
        `Alterado: ${changed.join(', ')}. Se não foi você, troque a senha e fale com o suporte.`);
    }
    json(res, 200, { ok: true });
  }),

  /**
   * Configuração pública consumida pelo frontend.
   * O token do Mapbox que vai aqui é o PÚBLICO (pk., restrito por URL na
   * conta Mapbox) e a chave do Google é a do NAVEGADOR (restrita por site).
   * Token e chave de servidor nunca saem do backend.
   */
  route('GET /api/config', null, async ({ res }) => {
    const { publicToken, mapboxEnabled, mapStyle } = await import('./mapbox.ts');
    const { browserKey, googleEnabled, googleVisualEnabled } = await import('./google-maps.ts');
    // "Forçar OpenStreetMap" vale para TUDO: com o provedor em 'osm', o token
    // nem é enviado — senão o app tentaria carregar um Mapbox com problema
    // (token revogado, cota estourada) em vez de usar o OSM que funciona.
    const forceOsm = getSetting('maps_provider') === 'osm';
    const { googleAllowed: underCap } = await import('./geo-usage.ts');
    const tk = forceOsm || !underCap('mb_maploads') ? null : publicToken();
    // Google primeiro quando há chave; o Mapbox segue junto como reserva
    // teto mensal de carregamentos do mapa do Google: passou, o mapa sai no OpenStreetMap
    const { googleAllowed } = await import('./geo-usage.ts');
    const gk = googleVisualEnabled() && googleAllowed('maploads') ? browserKey() : null;
    json(res, 200, {
      city_name: getSetting('city_name'),
      center: { lat: Number(getSetting('center_lat')), lng: Number(getSetting('center_lng')) },
      coverage_radius_km: Number(getSetting('coverage_radius_km')),
      welcome_message: getSetting('welcome_message'),
      google_client_id: process.env.GOOGLE_CLIENT_ID || null,
      review_sla_hours: Number(getSetting('review_sla_hours')),
      request_timeout_min: Number(getSetting('request_timeout_min')) || 0,
      photo_max_mb: Math.round(photoMaxBytes() / 1024 / 1024),
      maps: {
        google_key: gk,                 // pública por natureza; restrinja por site
        mapbox_token: tk,               // público por natureza; restrinja por URL
        provider: gk ? 'google' : tk ? 'mapbox' : 'osm',
        style: mapStyle(),
        server_routing: googleEnabled() ? 'google' : mapboxEnabled() ? 'mapbox' : 'osrm',
      },
    });
  }),
];
