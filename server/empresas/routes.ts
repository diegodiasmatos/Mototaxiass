/**
 * VAIRO EMPRESAS — rotas HTTP (remetente, motociclista, rastreio e central).
 *
 * Todas passam por requireEmp(): sem acesso, a resposta é 404, como se o
 * módulo não existisse. Toda troca de estado é um UPDATE condicional
 * (WHERE status = ...), então duas ações ao mesmo tempo nunca valem as duas.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, audit, setSetting } from '../db.ts';
import {
  ApiError, id, now, json, readBody, reqStr, reqNum, rateLimit, haversineM, isValidCpf,
} from '../util.ts';
import { route, type Route, type SessionUser } from '../router.ts';
import { notify, notifyAdmins } from '../notify.ts';
import { validatePhoto } from '../photos.ts';
import { BUSY_STATES } from '../rides.ts';
import {
  requireEmp, requireEmpAdmin, empAccess, empSetting, empNum, EMP_DEFAULTS, isTester,
  CATEGORIES, CARE, isFragile, PROHIBITED, DRIVER_ISSUES, SENDER_ISSUES,
  BEFORE_PICKUP, WITH_DRIVER, STATUS_PT, checkTransportRules, priceFor,
  codePair, newCode, codeHash, codeMatches, codeTtlMs, type CodeKind,
  empEvent, photosDir,
} from './core.ts';

// ---------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------

function getDelivery(deliveryId: string): any {
  const d = db.prepare('SELECT * FROM emp_deliveries WHERE id = ?').get(deliveryId) as any;
  if (!d) throw new ApiError(404, 'Entrega não encontrada.');
  return d;
}

/** CNPJ com dígitos verificadores. */
function isValidCnpj(v: string): boolean {
  const c = v.replace(/\D/g, '');
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((acc, wi, i) => acc + Number(c[i]) * wi, 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(c[12]) && calc(13) === Number(c[13]);
}

function optStr(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}
function point(v: any, label: string): { text: string; lat: number; lng: number } {
  const lat = reqNum(v?.lat, `${label} (lat)`), lng = reqNum(v?.lng, `${label} (lng)`);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ApiError(400, `Coordenadas inválidas: ${label}.`);
  return { text: reqStr(v?.text, label, 300), lat, lng };
}

/** Grava uma foto (data URL) da entrega. Devolve o id. */
function savePhoto(deliveryId: string, stage: string, dataUrl: unknown, byId: string): string {
  const m = typeof dataUrl === 'string' ? /^data:(image\/[a-z]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl) : null;
  if (!m) throw new ApiError(415, 'Foto inválida. Envie JPG, PNG ou WebP.');
  const { buf, info } = validatePhoto(Buffer.from(m[2], 'base64'), m[1].toLowerCase());
  const pid = id('epf');
  const ext = info.mime === 'image/png' ? 'png' : info.mime === 'image/webp' ? 'webp' : 'jpg';
  const file = `${stage}-${pid}.${ext}`;
  fs.writeFileSync(path.join(photosDir(deliveryId), file), buf, { mode: 0o600 });
  db.prepare(`INSERT INTO emp_photos (id, delivery_id, stage, file_name, mime, bytes, taken_by, at)
    VALUES (?,?,?,?,?,?,?,?)`).run(pid, deliveryId, stage, file, info.mime, buf.length, byId, now());
  return pid;
}

/** Corpo com até 4 fotos em data URL. */
const PHOTO_BODY = 4 * 7 * 1024 * 1024;

function photoList(deliveryId: string): any[] {
  return (db.prepare('SELECT id, stage, at FROM emp_photos WHERE delivery_id = ? ORDER BY at').all(deliveryId) as any[])
    .map(p => ({ ...p, url: `/api/emp/photos/${p.id}` }));
}

function timeline(deliveryId: string, full: boolean): any[] {
  const PUBLIC = ['criada', 'aceita', 'chegou_retirada', 'retirada', 'chegou_destino', 'entregue',
    'cancelada', 'em_analise', 'retomada', 'em_devolucao', 'devolvida', 'motorista_desistiu'];
  return (db.prepare('SELECT type, actor_role, details, lat, lng, at FROM emp_events WHERE delivery_id = ? ORDER BY id')
    .all(deliveryId) as any[])
    .filter(e => full || PUBLIC.includes(e.type))
    .map(e => full ? e : { type: e.type, at: e.at });
}

function driverCard(driverId: string | null, withPhone: boolean): any {
  if (!driverId) return null;
  const d = db.prepare(`SELECT u.name, u.phone, d.moto_brand, d.moto_model, d.moto_color, d.moto_plate,
    d.last_lat, d.last_lng, d.last_loc_at FROM users u LEFT JOIN drivers d ON d.user_id = u.id WHERE u.id = ?`)
    .get(driverId) as any;
  if (!d) return null;
  return {
    name: String(d.name || '').split(' ')[0],
    phone: withPhone ? d.phone : undefined,
    moto: [d.moto_brand, d.moto_model, d.moto_color].filter(Boolean).join(' '),
    plate: d.moto_plate,
    last_lat: d.last_lat, last_lng: d.last_lng, last_loc_at: d.last_loc_at,
  };
}

const base = (d: any) => ({
  id: d.id, status: d.status, status_label: STATUS_PT[d.status] || d.status,
  category: d.category, category_label: CATEGORIES[d.category],
  care: d.care, care_label: CARE[d.care], fragile: isFragile(d.care), care_notes: d.care_notes,
  weight_g: d.weight_g, dims_cm: [d.dim_l_cm, d.dim_w_cm, d.dim_h_cm],
  declared_cents: d.declared_cents, distance_m: d.distance_m, price_cents: d.price_cents,
  payment_note: d.payment_note,
  created_at: d.created_at, accepted_at: d.accepted_at, picked_up_at: d.picked_up_at,
  delivered_at: d.delivered_at, cancelled_at: d.cancelled_at, cancel_reason: d.cancel_reason,
});

/** Visão do remetente: tudo da entrega, menos os códigos (só o hash existe). */
function senderView(d: any): any {
  const live = ['motorista_a_caminho', 'no_local_retirada', 'em_transporte', 'no_destino'].includes(d.status);
  const drv = driverCard(d.driver_id, WITH_DRIVER.includes(d.status));
  if (drv && !live) { drv.last_lat = null; drv.last_lng = null; drv.last_loc_at = null; }
  return {
    ...base(d),
    sender: { name: d.sender_name, doc: d.sender_doc, phone: d.sender_phone },
    pickup: { text: d.pickup_text, lat: d.pickup_lat, lng: d.pickup_lng, complement: d.pickup_complement, reference: d.pickup_reference },
    recipient: { name: d.recipient_name, phone: d.recipient_phone },
    dropoff: { text: d.dropoff_text, lat: d.dropoff_lat, lng: d.dropoff_lng, complement: d.dropoff_complement, reference: d.dropoff_reference },
    description: d.description, notes: d.notes,
    codes: {
      pickup: '••••••', delivery: '••••••',
      pickup_expires_at: d.pickup_code_expires, delivery_expires_at: d.delivery_code_expires,
      can_regenerate_pickup: BEFORE_PICKUP.includes(d.status),
    },
    track_url: `/emp/rastreio#${d.track_token}`,
    driver: drv,
    timeline: timeline(d.id, false),
    photos: photoList(d.id),
    issues: db.prepare('SELECT id, kind, role, description, status, resolution, created_at FROM emp_issues WHERE delivery_id = ? ORDER BY created_at').all(d.id),
  };
}

/**
 * Visão do motociclista. Antes do aceite: só o necessário para decidir
 * (retirada, distâncias, encomenda, valor e alertas). Depois do aceite:
 * remetente e endereço de entrega. Destinatário só depois da retirada.
 * Os códigos nunca vêm para cá.
 */
function driverView(d: any, viewer: { lat?: number | null; lng?: number | null } = {}): any {
  const assigned = !!d.driver_id && WITH_DRIVER.includes(d.status) || ['entregue', 'devolvida'].includes(d.status);
  const picked = ['em_transporte', 'no_destino', 'entregue', 'em_devolucao', 'devolvida'].includes(d.status)
    || (d.status === 'em_analise' && !!d.picked_up_at);
  return {
    ...base(d),
    pickup: {
      text: d.pickup_text, lat: d.pickup_lat, lng: d.pickup_lng,
      complement: d.pickup_complement, reference: d.pickup_reference,
      dist_m: viewer.lat != null ? Math.round(haversineM(viewer.lat, viewer.lng!, d.pickup_lat, d.pickup_lng)) : null,
    },
    dropoff: assigned
      ? { text: d.dropoff_text, lat: d.dropoff_lat, lng: d.dropoff_lng, complement: d.dropoff_complement, reference: d.dropoff_reference }
      : { text: 'Liberado depois do aceite', approx_km: Math.round(d.distance_m / 100) / 10 },
    sender: assigned ? { name: d.sender_name, phone: d.sender_phone } : null,
    recipient: picked ? { name: d.recipient_name, phone: d.recipient_phone } : null,
    description: assigned ? d.description : null,
    notes: d.notes,
    fragile_alert: isFragile(d.care) ? {
      title: 'ATENÇÃO — PRODUTO FRÁGIL',
      text: 'Esta encomenda contém um produto que pode sofrer danos durante o transporte. '
        + 'Redobre os cuidados, evite impactos, quedas, inclinações indevidas e movimentos bruscos.',
      care: CARE[d.care], care_notes: d.care_notes,
    } : null,
    fragile_ack_at: d.fragile_ack_at,
    pickup_locked_until: d.pickup_locked_until > now() ? d.pickup_locked_until : null,
    delivery_locked_until: d.delivery_locked_until > now() ? d.delivery_locked_until : null,
    timeline: assigned ? timeline(d.id, false) : [],
  };
}

/** Rastreio por link (destinatário): andamento, sem dados privados do remetente. */
function trackView(d: any): any {
  const live = ['motorista_a_caminho', 'no_local_retirada', 'em_transporte', 'no_destino'].includes(d.status);
  const drv = driverCard(d.driver_id, false);
  return {
    status: d.status, status_label: STATUS_PT[d.status] || d.status,
    sender_name: d.sender_name,
    recipient_first_name: String(d.recipient_name).split(' ')[0],
    dropoff_text: d.dropoff_text,
    category_label: CATEGORIES[d.category],
    driver: drv ? {
      name: drv.name, moto: drv.moto, plate: drv.plate,
      last_lat: live ? drv.last_lat : null, last_lng: live ? drv.last_lng : null,
    } : null,
    timeline: timeline(d.id, false),
    created_at: d.created_at, delivered_at: d.delivered_at,
  };
}

/** O mototaxista está ocupado com corrida de passageiro ou outra entrega? */
function driverBusy(driverId: string, exceptId?: string): boolean {
  const ride = db.prepare(`SELECT 1 FROM rides WHERE driver_id = ? AND status IN (${BUSY_STATES.map(() => '?').join(',')}) LIMIT 1`)
    .get(driverId, ...BUSY_STATES);
  if (ride) return true;
  return !!db.prepare(`SELECT 1 FROM emp_deliveries WHERE driver_id = ? AND id <> ?
    AND status IN (${WITH_DRIVER.map(() => '?').join(',')}) LIMIT 1`).get(driverId, exceptId ?? '', ...WITH_DRIVER);
}

function requireApprovedDriver(userId: string): any {
  const d = db.prepare(`SELECT d.*, u.blocked FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.user_id = ?`).get(userId) as any;
  if (!d || d.status !== 'approved') throw new ApiError(403, 'Seu cadastro de motociclista precisa estar aprovado.');
  if (d.blocked) throw new ApiError(403, 'Conta bloqueada.');
  return d;
}

/** Entrega atribuída a este motociclista. */
function myDelivery(user: SessionUser, deliveryId: string): any {
  const d = getDelivery(deliveryId);
  if (d.driver_id !== user.id) throw new ApiError(403, 'Esta entrega não é sua.');
  return d;
}

/** Troca de estado atômica: só vale se a entrega ainda estiver no estado esperado. */
function transition(deliveryId: string, from: string | string[], set: Record<string, unknown>): void {
  const fromList = Array.isArray(from) ? from : [from];
  const cols = Object.keys(set);
  const r = db.prepare(`UPDATE emp_deliveries SET ${cols.map(c => `${c} = ?`).join(', ')}
    WHERE id = ? AND status IN (${fromList.map(() => '?').join(',')})`)
    .run(...cols.map(c => set[c] as any), deliveryId, ...fromList);
  if (r.changes !== 1) throw new ApiError(409, 'A entrega mudou de situação. Atualize a tela.');
}

/**
 * Confere um código. Erro conta tentativa; muitos erros seguidos dão uma
 * espera e avisam a central. Devolve só se o código estiver certo.
 */
function checkCode(d: any, kind: CodeKind, typedRaw: unknown, actor: SessionUser, loc: any): void {
  const typed = String(typedRaw ?? '').replace(/\D/g, '');
  if (!typed) throw new ApiError(400, kind === 'retirada'
    ? 'Digite o código de retirada que o remetente informar.' : 'Digite o código que o destinatário informar.');
  const pre = kind === 'retirada' ? 'pickup' : 'delivery';
  const t = now();
  const locked = d[`${pre}_locked_until`];
  if (locked && locked > t) {
    throw new ApiError(429, `Muitas tentativas erradas. Aguarde ${Math.ceil((locked - t) / 60000)} min e confira o código.`);
  }
  if (d[`${pre}_code_expires`] < t) {
    empEvent(d.id, `codigo_${kind}_expirado`, actor, null, loc);
    throw new ApiError(410, kind === 'retirada'
      ? 'O código de retirada expirou. Peça ao remetente para gerar um novo no app.'
      : 'O código de entrega expirou. Acione o suporte da VAIRO.');
  }
  if (codeMatches(d.id, kind, typed, d[`${pre}_code_hash`])) return;

  const attempts = (d[`${pre}_attempts`] || 0) + 1;
  const max = Math.max(1, empNum('emp_max_attempts'));
  const lock = attempts >= max;
  db.prepare(`UPDATE emp_deliveries SET ${pre}_attempts = ?, ${pre}_locked_until = ? WHERE id = ?`)
    .run(lock ? 0 : attempts, lock ? t + Math.max(1, empNum('emp_lock_min')) * 60_000 : null, d.id);
  empEvent(d.id, `codigo_${kind}_incorreto`, actor, { tentativa: attempts, bloqueio: lock }, loc);
  if (lock) {
    notifyAdmins('fraud_suspect', 'VAIRO Empresas: código errado várias vezes',
      { body: `Código de ${kind} errado ${max} vezes na entrega ${d.id}.`, push: false });
    throw new ApiError(429, `Código incorreto. Muitas tentativas: aguarde ${empNum('emp_lock_min')} minutos.`);
  }
  throw new ApiError(422, `Código incorreto (${max - attempts} tentativa${max - attempts === 1 ? '' : 's'} antes de uma espera).`);
}

/** Avisa os motociclistas com acesso ao módulo que há entrega nova. */
function offerToDrivers(d: any): number {
  const rows = db.prepare(`SELECT d.user_id FROM drivers d JOIN users u ON u.id = d.user_id
    WHERE d.status = 'approved' AND d.online = 1 AND u.blocked = 0`).all() as any[];
  let n = 0;
  for (const r of rows) {
    const u = { id: r.user_id, role: 'driver', blocked: 0 } as any;
    if (!empAccess(u) || driverBusy(r.user_id)) continue;
    notify(r.user_id, 'emp_offer', '📦 Nova entrega disponível',
      { body: `${CATEGORIES[d.category]} · R$ ${(d.price_cents / 100).toFixed(2).replace('.', ',')}${isFragile(d.care) ? ' · FRÁGIL' : ''}`, url: '/emp/motorista' });
    n++;
  }
  return n;
}

function notifySender(d: any, title: string, body: string): void {
  notify(d.sender_id, 'emp_update', title, { body, url: '/emp' });
}

// ---------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------

export const empresasRoutes: Route[] = [

  /** Diz ao app se o módulo existe para esta conta (sem acesso: 404). */
  route('GET /api/emp/me', 'any', ({ res, user }) => {
    const u = requireEmp(user);
    json(res, 200, {
      ok: true, role: u.role, enabled: empSetting('emp_enabled') === '1', tester: isTester(u.id),
      categories: CATEGORIES, care: CARE, prohibited: PROHIBITED,
      driver_issues: DRIVER_ISSUES, sender_issues: SENDER_ISSUES,
      limits: {
        max_weight_g: empNum('emp_max_weight_g'), max_side_cm: empNum('emp_max_side_cm'),
        max_sum_cm: empNum('emp_max_sum_cm'), max_declared_cents: empNum('emp_max_declared_cents'),
        cold_chain: empSetting('emp_cold_chain') === '1',
      },
      payments_enabled: false,
    });
  }),

  // ======================= remetente =======================

  /** Prévia de preço (rota real) antes de criar. */
  route('POST /api/emp/quote', 'any', async ({ req, res, user }) => {
    requireEmp(user);
    const b = await readBody(req);
    const pickup = point(b.pickup, 'retirada'), dropoff = point(b.dropoff, 'entrega');
    const { route: computeRoute, assertInCoverage } = await import('../geo.ts');
    assertInCoverage(pickup, 'retirada');
    assertInCoverage(dropoff, 'entrega');
    const rt = await computeRoute(pickup, dropoff);
    json(res, 200, { distance_m: rt.distance_m, price_cents: priceFor(rt.distance_m), estimated: !!rt.estimated });
  }),

  /** Cria a entrega. Idempotente pela chave do pedido; os dois códigos aparecem UMA vez. */
  route('POST /api/emp/deliveries', 'any', async ({ req, res, user }) => {
    const u = requireEmp(user, ['passenger', 'admin']);
    if (!rateLimit(`emp-create:${u.id}`, 120, 3600_000)) throw new ApiError(429, 'Muitos pedidos. Aguarde um pouco.');
    const b = await readBody(req, PHOTO_BODY);
    const idem = String(b.idempotency_key || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (idem.length < 8) throw new ApiError(400, 'Pedido sem identificação. Atualize a página e tente de novo.');

    const replay = db.prepare('SELECT * FROM emp_deliveries WHERE sender_id = ? AND idem_key = ?').get(u.id, idem) as any;
    if (replay) { json(res, 200, { replay: true, delivery: senderView(replay) }); return; }

    const senderName = reqStr(b.sender?.name, 'nome ou razão social', 120);
    const doc = String(b.sender?.doc || '').replace(/\D/g, '');
    if (!(doc.length === 11 ? isValidCpf(doc) : doc.length === 14 ? isValidCnpj(doc) : false)) {
      throw new ApiError(400, 'CPF ou CNPJ inválido.');
    }
    const senderPhone = reqStr(b.sender?.phone, 'telefone de quem envia', 25);
    const pickup = point(b.pickup, 'endereço de retirada');
    const recipientName = reqStr(b.recipient?.name, 'nome de quem recebe', 120);
    if (recipientName.trim().split(/\s+/).length < 2) throw new ApiError(400, 'Informe o nome completo de quem recebe.');
    const recipientPhone = reqStr(b.recipient?.phone, 'telefone de quem recebe', 25);
    const dropoff = point(b.dropoff, 'endereço de entrega');
    const category = reqStr(b.item?.category, 'categoria', 30);
    const description = reqStr(b.item?.description, 'descrição do conteúdo', 300);
    const weight = Math.round(reqNum(b.item?.weight_g, 'peso'));
    const dims: [number, number, number] = [
      Math.round(reqNum(b.item?.dims_cm?.[0], 'comprimento')),
      Math.round(reqNum(b.item?.dims_cm?.[1], 'largura')),
      Math.round(reqNum(b.item?.dims_cm?.[2], 'altura')),
    ];
    const declared = Math.round(reqNum(b.item?.declared_cents ?? 0, 'valor declarado'));
    const care = CARE[b.item?.care] ? b.item.care : null;
    if (!care) throw new ApiError(400, 'Informe o tipo de cuidado (produto comum, frágil...).');
    const careNotes = optStr(b.item?.care_notes, 300);
    if (care === 'outro' && !careNotes) throw new ApiError(400, 'Descreva o cuidado especial.');
    checkTransportRules({
      category, weight_g: weight, dims, declared_cents: declared,
      needs_refrigeration: b.item?.needs_refrigeration === true, accept_policy: b.accept_policy === true,
    });
    if (haversineM(pickup.lat, pickup.lng, dropoff.lat, dropoff.lng) < 50) {
      throw new ApiError(422, 'Retirada e entrega são praticamente o mesmo lugar.');
    }
    const { route: computeRoute, assertInCoverage } = await import('../geo.ts');
    assertInCoverage(pickup, 'retirada');
    assertInCoverage(dropoff, 'entrega');

    // pedido igual há menos de 1 minuto (outro clique, outra aba): é duplicado
    const dup = db.prepare(`SELECT id FROM emp_deliveries WHERE sender_id = ? AND created_at > ?
      AND pickup_text = ? AND dropoff_text = ? AND description = ? AND status NOT IN ('cancelada')`)
      .get(u.id, now() - 60_000, pickup.text, dropoff.text, description) as any;
    if (dup) throw new ApiError(409, 'Você acabou de pedir esta mesma entrega. Confira em "Minhas entregas".');

    const rt = await computeRoute(pickup, dropoff);
    const did = id('ent');
    const codes = codePair();
    const t = now();
    const ttl = codeTtlMs();
    try {
      db.exec('BEGIN IMMEDIATE');
      // a chave do pedido pode ter chegado por outra requisição no meio do caminho
      const again = db.prepare('SELECT id FROM emp_deliveries WHERE sender_id = ? AND idem_key = ?').get(u.id, idem);
      if (again) throw new ApiError(409, 'Pedido já recebido. Confira em "Minhas entregas".');
      db.prepare(`INSERT INTO emp_deliveries (id, sender_id, idem_key, status,
          sender_name, sender_doc, sender_phone, pickup_text, pickup_lat, pickup_lng, pickup_complement, pickup_reference,
          recipient_name, recipient_phone, dropoff_text, dropoff_lat, dropoff_lng, dropoff_complement, dropoff_reference,
          category, description, weight_g, dim_l_cm, dim_w_cm, dim_h_cm, declared_cents, care, care_notes, notes,
          distance_m, price_cents, payment_note, track_token,
          pickup_code_hash, pickup_code_expires, delivery_code_hash, delivery_code_expires, created_at)
        VALUES (?,?,?,'aguardando_motorista', ?,?,?,?,?,?,?,?, ?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?,?,?, ?,?,?,?, ?,?,?,?,?)`)
        .run(did, u.id, idem,
          senderName, doc, senderPhone, pickup.text, pickup.lat, pickup.lng,
          optStr(b.pickup?.complement, 120), optStr(b.pickup?.reference, 200),
          recipientName, recipientPhone, dropoff.text, dropoff.lat, dropoff.lng,
          optStr(b.dropoff?.complement, 120), optStr(b.dropoff?.reference, 200),
          category, description, weight, dims[0], dims[1], dims[2], declared, care, careNotes, optStr(b.item?.notes, 500),
          rt.distance_m, priceFor(rt.distance_m), 'Cobrança desativada nesta fase de testes', crypto.randomBytes(18).toString('base64url'),
          codeHash(did, 'retirada', codes.pickup), t + ttl, codeHash(did, 'entrega', codes.delivery), t + ttl, t);
      empEvent(did, 'criada', u, { preco: priceFor(rt.distance_m), distancia_m: rt.distance_m });
      if (b.photo) savePhoto(did, 'envio', b.photo, u.id);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* já desfeita */ } throw e; }

    const d = getDelivery(did);
    const notified = offerToDrivers(d);
    json(res, 201, {
      delivery: senderView(d),
      notified_drivers: notified,
      // mostrados UMA vez: no banco só existe o hash
      codes_once: {
        pickup: codes.pickup,
        delivery: codes.delivery,
        expires_at: t + ttl,
        how: 'Informe o código de RETIRADA ao motociclista quando ele chegar. Envie o código de ENTREGA só para quem vai receber: o motociclista precisa dele no destino.',
      },
    });
  }),

  route('GET /api/emp/deliveries', 'any', ({ res, user }) => {
    const u = requireEmp(user);
    const rows = db.prepare('SELECT * FROM emp_deliveries WHERE sender_id = ? ORDER BY created_at DESC LIMIT 50').all(u.id) as any[];
    json(res, 200, { deliveries: rows.map(senderView) });
  }),

  route('GET /api/emp/deliveries/:id', 'any', ({ res, user, params }) => {
    const u = requireEmp(user);
    const d = getDelivery(params.id);
    if (d.sender_id !== u.id) throw new ApiError(404, 'Entrega não encontrada.');
    json(res, 200, { delivery: senderView(d) });
  }),

  /** Cancelamento pelo remetente: só antes da retirada. */
  route('POST /api/emp/deliveries/:id/cancel', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user);
    const d = getDelivery(params.id);
    if (d.sender_id !== u.id) throw new ApiError(404, 'Entrega não encontrada.');
    if (!BEFORE_PICKUP.includes(d.status)) {
      throw new ApiError(409, d.picked_up_at
        ? 'A encomenda já foi retirada: não dá para cancelar. Abra uma ocorrência para a central resolver (devolução ou entrega).'
        : 'Esta entrega não pode mais ser cancelada.');
    }
    const b = await readBody(req);
    const reason = optStr(b.reason, 300) || 'Cancelada pelo remetente';
    transition(d.id, BEFORE_PICKUP, { status: 'cancelada', cancelled_at: now(), cancelled_by: 'remetente', cancel_reason: reason });
    empEvent(d.id, 'cancelada', u, reason);
    if (d.driver_id) notify(d.driver_id, 'emp_update', 'Entrega cancelada pelo remetente', { body: reason, url: '/emp/motorista' });
    json(res, 200, { ok: true });
  }),

  /** Novo código de retirada (o anterior deixa de valer). Só antes da retirada. */
  route('POST /api/emp/deliveries/:id/pickup-code', 'any', ({ res, user, params }) => {
    const u = requireEmp(user);
    const d = getDelivery(params.id);
    if (d.sender_id !== u.id) throw new ApiError(404, 'Entrega não encontrada.');
    if (!BEFORE_PICKUP.includes(d.status)) throw new ApiError(409, 'A encomenda já foi retirada.');
    if (!rateLimit(`emp-regen:${d.id}`, 5, 3600_000)) throw new ApiError(429, 'Muitos códigos gerados. Aguarde.');
    let code = newCode();
    // nunca igual ao de entrega
    while (codeMatches(d.id, 'entrega', code, d.delivery_code_hash)) code = newCode();
    const exp = now() + codeTtlMs();
    transition(d.id, BEFORE_PICKUP, { pickup_code_hash: codeHash(d.id, 'retirada', code), pickup_code_expires: exp, pickup_attempts: 0, pickup_locked_until: null });
    empEvent(d.id, 'codigo_retirada_novo', u);
    json(res, 200, { pickup_code_once: code, expires_at: exp });
  }),

  /** Ocorrência aberta pelo remetente. */
  route('POST /api/emp/deliveries/:id/issue', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user);
    const d = getDelivery(params.id);
    if (d.sender_id !== u.id) throw new ApiError(404, 'Entrega não encontrada.');
    const b = await readBody(req);
    const kind = SENDER_ISSUES[b.kind] ? b.kind : null;
    if (!kind) throw new ApiError(400, 'Escolha o tipo do problema.');
    const iid = id('eis');
    db.prepare(`INSERT INTO emp_issues (id, delivery_id, user_id, role, kind, description, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(iid, d.id, u.id, 'remetente', kind, optStr(b.description, 1000), now());
    empEvent(d.id, 'ocorrencia_remetente', u, kind);
    notifyAdmins('issue', '📦 VAIRO Empresas: ocorrência do remetente', { body: `${SENDER_ISSUES[kind]} — entrega ${d.id}`, push: false });
    json(res, 201, { ok: true, id: iid });
  }),

  /** Devolução: o remetente confirma que recebeu a encomenda de volta. */
  route('POST /api/emp/deliveries/:id/return-received', 'any', ({ res, user, params }) => {
    const u = requireEmp(user);
    const d = getDelivery(params.id);
    if (d.sender_id !== u.id) throw new ApiError(404, 'Entrega não encontrada.');
    transition(d.id, 'em_devolucao', { status: 'devolvida', returned_at: now() });
    empEvent(d.id, 'devolvida', u, 'remetente confirmou o recebimento de volta');
    if (d.driver_id) notify(d.driver_id, 'emp_update', 'Devolução confirmada', { body: 'O remetente confirmou que recebeu a encomenda.', url: '/emp/motorista' });
    json(res, 200, { ok: true });
  }),

  // ======================= motociclista =======================

  route('GET /api/emp/driver/offers', 'any', ({ res, user }) => {
    const u = requireEmp(user, ['driver']);
    const drv = requireApprovedDriver(u.id);
    const active = db.prepare(`SELECT * FROM emp_deliveries WHERE driver_id = ? AND status IN (${WITH_DRIVER.map(() => '?').join(',')})
      ORDER BY accepted_at DESC LIMIT 1`).get(u.id, ...WITH_DRIVER) as any;
    const rows = active ? [] : db.prepare(`SELECT * FROM emp_deliveries WHERE status = 'aguardando_motorista'
      ORDER BY created_at LIMIT 20`).all() as any[];
    const me = { lat: drv.last_lat, lng: drv.last_lng };
    json(res, 200, {
      active: active ? driverView(active, me) : null,
      offers: rows.map(r => driverView(r, me)),
      online: !!drv.online,
    });
  }),

  /** Aceite atômico: só um motociclista consegue. Produto frágil exige confirmar o alerta. */
  route('POST /api/emp/driver/:id/accept', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    requireApprovedDriver(u.id);
    const b = await readBody(req);
    const d = getDelivery(params.id);
    if (d.status !== 'aguardando_motorista' || d.driver_id) throw new ApiError(409, 'Esta entrega já foi aceita por outro motociclista.');
    if (driverBusy(u.id, d.id)) throw new ApiError(409, 'Termine a corrida ou entrega atual antes de aceitar outra.');
    if (isFragile(d.care) && b.fragile_ack !== true) {
      json(res, 409, { error: 'Confirme que leu o alerta de produto frágil.', code: 'confirme_fragil' }); return;
    }
    const t = now();
    const r = db.prepare(`UPDATE emp_deliveries SET status = 'motorista_a_caminho', driver_id = ?, accepted_at = ?,
        fragile_ack_at = ? WHERE id = ? AND status = 'aguardando_motorista' AND driver_id IS NULL`)
      .run(u.id, t, isFragile(d.care) ? t : null, d.id);
    if (r.changes !== 1) throw new ApiError(409, 'Esta entrega já foi aceita por outro motociclista.');
    empEvent(d.id, 'aceita', u, isFragile(d.care) ? 'alerta de fragilidade confirmado' : null, b);
    notifySender(d, '🏍️ Motociclista a caminho da retirada', 'Tenha em mãos o código de retirada.');
    json(res, 200, { delivery: driverView(getDelivery(d.id)) });
  }),

  route('POST /api/emp/driver/:id/arrived-pickup', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    const b = await readBody(req);
    transition(d.id, 'motorista_a_caminho', { status: 'no_local_retirada', arrived_pickup_at: now() });
    empEvent(d.id, 'chegou_retirada', u, null, b);
    notifySender(d, 'O motociclista chegou para retirar', 'Confira a embalagem e informe o código de retirada.');
    json(res, 200, { delivery: driverView(getDelivery(d.id)) });
  }),

  /**
   * Retirada: conferência da embalagem + foto(s) + código de retirada.
   * Tudo é conferido antes; só com o código certo a encomenda passa a ser
   * responsabilidade do motociclista.
   */
  route('POST /api/emp/driver/:id/pickup', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    if (d.status !== 'no_local_retirada') {
      throw new ApiError(409, d.status === 'motorista_a_caminho'
        ? 'Toque em "Cheguei para retirar" antes.' : 'A entrega não está aguardando retirada.');
    }
    const b = await readBody(req, PHOTO_BODY);
    const c = b.checklist || {};
    const fails: string[] = [];
    if (c.fechada !== true) fails.push('a embalagem precisa estar completamente fechada');
    if (c.lacre_intacto !== true) fails.push('o lacre precisa estar intacto');
    if (c.danos !== false) fails.push('o pacote não pode ter danos externos');
    if (c.compativel !== true) fails.push('tamanho e peso precisam ser compatíveis com a moto');
    if (c.instrucoes_lidas !== true) fails.push('confirme que leu as instruções especiais');
    if (fails.length) {
      empEvent(d.id, 'conferencia_recusada', u, fails, b);
      throw new ApiError(422, `Não retire a encomenda: ${fails.join('; ')}. Use "Informar problema" se precisar.`);
    }
    const photos = Array.isArray(b.photos) ? b.photos.slice(0, 4) : [];
    if (!photos.length) throw new ApiError(400, 'Tire pelo menos uma foto da embalagem fechada.');

    checkCode(d, 'retirada', b.code, u, b);   // erro: conta tentativa e para aqui

    const t = now();
    transition(d.id, 'no_local_retirada', {
      status: 'em_transporte', picked_up_at: t, pickup_attempts: 0, pickup_locked_until: null,
      // código usado não serve mais
      pickup_code_expires: t, checklist_json: JSON.stringify({ ...c, em: t }),
    });
    for (const p of photos) savePhoto(d.id, 'retirada', p, u.id);
    empEvent(d.id, 'retirada', u, 'código de retirada conferido · embalagem fechada e lacrada', b);
    notifySender(d, '📦 Encomenda retirada', 'O motociclista está levando a encomenda ao destino.');
    json(res, 200, { delivery: driverView(getDelivery(d.id)) });
  }),

  route('POST /api/emp/driver/:id/arrived-dropoff', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    const b = await readBody(req);
    transition(d.id, 'em_transporte', { status: 'no_destino', arrived_dropoff_at: now() });
    empEvent(d.id, 'chegou_destino', u, null, b);
    notifySender(d, 'O motociclista chegou ao destino', 'Ele vai pedir o código de entrega a quem recebe.');
    json(res, 200, { delivery: driverView(getDelivery(d.id)) });
  }),

  /** Entrega: só com o código do destinatário. Foto opcional. */
  route('POST /api/emp/driver/:id/deliver', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    if (d.status !== 'no_destino') {
      throw new ApiError(409, d.status === 'em_transporte' ? 'Toque em "Cheguei ao destino" antes.' : 'A entrega não está no destino.');
    }
    const b = await readBody(req, PHOTO_BODY);
    checkCode(d, 'entrega', b.code, u, b);
    const t = now();
    transition(d.id, 'no_destino', {
      status: 'entregue', delivered_at: t, delivery_attempts: 0, delivery_locked_until: null, delivery_code_expires: t,
    });
    if (b.photo) savePhoto(d.id, 'entrega', b.photo, u.id);
    empEvent(d.id, 'entregue', u, 'código do destinatário conferido', b);
    notifySender(d, '✅ Entrega concluída', 'A encomenda foi entregue a quem recebe.');
    json(res, 200, { delivery: driverView(getDelivery(d.id)) });
  }),

  /**
   * Problema informado pelo motociclista. Antes da retirada ele pode
   * desistir (a entrega volta para a fila). Depois da retirada a entrega vai
   * para análise da central e continua sob responsabilidade dele: nada de
   * deixar a encomenda em qualquer lugar.
   */
  route('POST /api/emp/driver/:id/issue', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    const b = await readBody(req);
    const kind = DRIVER_ISSUES[b.kind] ? b.kind : null;
    if (!kind) throw new ApiError(400, 'Escolha o tipo do problema.');
    const desc = optStr(b.description, 1000);
    const iid = id('eis');
    db.prepare(`INSERT INTO emp_issues (id, delivery_id, user_id, role, kind, description, created_at) VALUES (?,?,?,?,?,?,?)`)
      .run(iid, d.id, u.id, 'motorista', kind, desc, now());
    empEvent(d.id, 'ocorrencia_motorista', u, kind, b);

    let outcome = 'registrada';
    if (BEFORE_PICKUP.includes(d.status) && b.give_up === true) {
      transition(d.id, ['motorista_a_caminho', 'no_local_retirada'], {
        status: 'aguardando_motorista', driver_id: null, accepted_at: null, arrived_pickup_at: null, fragile_ack_at: null,
      });
      empEvent(d.id, 'motorista_desistiu', u, DRIVER_ISSUES[kind]);
      notifySender(d, 'Procurando outro motociclista', `O anterior não pôde continuar (${DRIVER_ISSUES[kind]}).`);
      offerToDrivers(getDelivery(d.id));
      outcome = 'voltou_para_fila';
    } else if (['em_transporte', 'no_destino'].includes(d.status)) {
      transition(d.id, ['em_transporte', 'no_destino'], { status: 'em_analise', prev_status: d.status });
      empEvent(d.id, 'em_analise', u, DRIVER_ISSUES[kind], b);
      notifySender(d, 'Entrega em análise', 'A central está resolvendo um imprevisto. A encomenda continua com o motociclista.');
      outcome = 'em_analise';
    }
    notifyAdmins('issue', '📦 VAIRO Empresas: ocorrência do motociclista',
      { body: `${DRIVER_ISSUES[kind]} — entrega ${d.id}`, push: kind === 'acidente' });
    json(res, 201, { ok: true, id: iid, outcome, delivery: driverView(getDelivery(d.id)) });
  }),

  /** Devolução autorizada pela central: o motociclista registra que chegou ao remetente. */
  route('POST /api/emp/driver/:id/return-arrived', 'any', async ({ req, res, user, params }) => {
    const u = requireEmp(user, ['driver']);
    const d = myDelivery(u, params.id);
    if (d.status !== 'em_devolucao') throw new ApiError(409, 'A entrega não está em devolução.');
    const b = await readBody(req);
    empEvent(d.id, 'devolucao_no_remetente', u, null, b);
    notifySender(d, 'Motociclista chegou com a sua encomenda', 'Confira e toque em "Recebi de volta" no app.');
    json(res, 200, { ok: true });
  }),

  // ======================= fotos =======================

  /** Foto da entrega: remetente, motociclista da entrega ou central. */
  route('GET /api/emp/photos/:id', 'any', ({ res, user, params }) => {
    const u = requireEmp(user);
    const p = db.prepare('SELECT * FROM emp_photos WHERE id = ?').get(params.id) as any;
    const d = p ? db.prepare('SELECT sender_id, driver_id FROM emp_deliveries WHERE id = ?').get(p.delivery_id) as any : null;
    if (!p || !d || !(u.role === 'admin' || d.sender_id === u.id || d.driver_id === u.id)) {
      throw new ApiError(404, 'Foto não encontrada.');
    }
    let body: Buffer;
    try { body = fs.readFileSync(path.join(photosDir(p.delivery_id), p.file_name)); }
    catch { throw new ApiError(404, 'Foto não encontrada.'); }
    res.writeHead(200, {
      'Content-Type': p.mime, 'Content-Length': body.length, 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(body);
  }),

  // ======================= rastreio (destinatário) =======================

  /** Andamento por link (sem login). O link só existe para quem recebeu do remetente. */
  route('GET /api/emp/track/:token', null, ({ res, params, ip }) => {
    if (!rateLimit(`emp-track:${ip}`, 60, 60_000)) throw new ApiError(429, 'Aguarde um instante.');
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(params.token)) throw new ApiError(404, 'Entrega não encontrada.');
    const d = db.prepare('SELECT * FROM emp_deliveries WHERE track_token = ?').get(params.token) as any;
    if (!d) throw new ApiError(404, 'Entrega não encontrada.');
    json(res, 200, { delivery: trackView(d) });
  }),

  // ======================= central =======================

  route('GET /api/emp/admin/overview', 'any', ({ res, user }) => {
    requireEmpAdmin(user);
    const counts = db.prepare('SELECT status, COUNT(*) c FROM emp_deliveries GROUP BY status').all();
    const testers = db.prepare(`SELECT t.user_id, u.name, u.email, u.role, t.added_at FROM emp_testers t
      JOIN users u ON u.id = t.user_id ORDER BY t.added_at DESC`).all();
    const settings = Object.fromEntries(Object.keys(EMP_DEFAULTS).map(k => [k, empSetting(k)]));
    const open = (db.prepare(`SELECT COUNT(*) c FROM emp_issues WHERE status = 'aberta'`).get() as any).c;
    json(res, 200, { counts, testers, settings, open_issues: open });
  }),

  /** Ajustes do módulo. Ligar para todos exige digitar LIBERAR. */
  route('PUT /api/emp/admin/settings', 'any', async ({ req, res, user }) => {
    requireEmpAdmin(user);
    const b = await readBody(req);
    const changed: string[] = [];
    for (const k of Object.keys(EMP_DEFAULTS)) {
      if (b[k] === undefined) continue;
      const v = String(b[k]).trim();
      if (k === 'emp_enabled' || k === 'emp_cold_chain') {
        if (!['0', '1'].includes(v)) throw new ApiError(400, `Valor inválido para ${k}.`);
        if (k === 'emp_enabled' && v === '1' && b.confirm !== 'LIBERAR') {
          throw new ApiError(400, 'Para liberar o VAIRO Empresas para todos, digite LIBERAR. Isso o torna visível para passageiros e motociclistas.');
        }
      } else if (!/^\d{1,9}$/.test(v) || Number(v) <= 0) {
        throw new ApiError(400, `Valor inválido para ${k}.`);
      }
      setSetting(k, v);
      changed.push(`${k}=${v}`);
    }
    if (changed.length) audit(user!.id, 'emp_settings', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true, changed });
  }),

  /** Contas de teste: veem o módulo mesmo desligado. */
  route('POST /api/emp/admin/testers', 'any', async ({ req, res, user }) => {
    requireEmpAdmin(user);
    const b = await readBody(req);
    const email = reqStr(b.email, 'e-mail da conta', 160);
    const target = db.prepare('SELECT id, role, name FROM users WHERE email = ?').get(email) as any;
    if (!target) throw new ApiError(404, 'Nenhuma conta com esse e-mail.');
    if (target.role === 'admin') throw new ApiError(400, 'Administradores já têm acesso.');
    db.prepare('INSERT OR IGNORE INTO emp_testers (user_id, added_by, added_at) VALUES (?,?,?)').run(target.id, user!.id, now());
    audit(user!.id, 'emp_tester_add', 'user', target.id, email);
    json(res, 201, { ok: true, user: { id: target.id, name: target.name, role: target.role } });
  }),
  route('DELETE /api/emp/admin/testers/:id', 'any', ({ res, user, params }) => {
    requireEmpAdmin(user);
    db.prepare('DELETE FROM emp_testers WHERE user_id = ?').run(params.id);
    audit(user!.id, 'emp_tester_remove', 'user', params.id);
    json(res, 200, { ok: true });
  }),

  /** Lista e pesquisa (identificador, remetente, destinatário, telefone, motociclista). */
  route('GET /api/emp/admin/deliveries', 'any', ({ res, user, query }) => {
    requireEmpAdmin(user);
    const q = (query.get('q') || '').trim().slice(0, 80);
    const st = query.get('status') || '';
    const where: string[] = [], args: any[] = [];
    if (st && STATUS_PT[st]) { where.push('d.status = ?'); args.push(st); }
    if (st === 'problemas') where.push(`(d.status IN ('em_analise','em_devolucao') OR EXISTS (SELECT 1 FROM emp_issues i WHERE i.delivery_id = d.id AND i.status = 'aberta'))`);
    if (q) {
      where.push(`(d.id LIKE ? OR d.sender_name LIKE ? OR d.recipient_name LIKE ? OR d.recipient_phone LIKE ? OR d.sender_phone LIKE ? OR u.name LIKE ?)`);
      const like = `%${q}%`; args.push(like, like, like, like, like, like);
    }
    const rows = db.prepare(`SELECT d.*, u.name driver_name FROM emp_deliveries d LEFT JOIN users u ON u.id = d.driver_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.created_at DESC LIMIT 100`).all(...args) as any[];
    json(res, 200, {
      deliveries: rows.map(d => ({
        id: d.id, status: d.status, status_label: STATUS_PT[d.status], created_at: d.created_at,
        sender_name: d.sender_name, recipient_name: d.recipient_name, driver_name: d.driver_name,
        category_label: CATEGORIES[d.category], fragile: isFragile(d.care), price_cents: d.price_cents,
      })),
    });
  }),

  /** Detalhe completo: histórico, tentativas de código, fotos e ocorrências. */
  route('GET /api/emp/admin/deliveries/:id', 'any', ({ res, user, params }) => {
    requireEmpAdmin(user);
    const d = getDelivery(params.id);
    audit(user!.id, 'emp_view', 'emp_delivery', d.id);
    const view = senderView(d);
    json(res, 200, {
      delivery: {
        ...view,
        sender_id: d.sender_id, driver_id: d.driver_id,
        driver: driverCard(d.driver_id, true),
        checklist: d.checklist_json ? JSON.parse(d.checklist_json) : null,
        attempts: {
          pickup: d.pickup_attempts, pickup_locked_until: d.pickup_locked_until,
          delivery: d.delivery_attempts, delivery_locked_until: d.delivery_locked_until,
        },
        timeline: timeline(d.id, true),
        issues: db.prepare(`SELECT i.*, u.name user_name FROM emp_issues i LEFT JOIN users u ON u.id = i.user_id
          WHERE i.delivery_id = ? ORDER BY i.created_at`).all(d.id),
      },
    });
  }),

  /** Cancelamento pela central: só antes da retirada (depois, use "resolver"). */
  route('POST /api/emp/admin/deliveries/:id/cancel', 'any', async ({ req, res, user, params }) => {
    requireEmpAdmin(user);
    const d = getDelivery(params.id);
    const b = await readBody(req);
    const reason = reqStr(b.reason, 'motivo', 300);
    if (!BEFORE_PICKUP.includes(d.status)) {
      throw new ApiError(409, 'A encomenda já foi retirada: use "Resolver" (retomar a entrega ou devolver ao remetente).');
    }
    transition(d.id, BEFORE_PICKUP, { status: 'cancelada', cancelled_at: now(), cancelled_by: 'central', cancel_reason: reason });
    empEvent(d.id, 'cancelada', user, `central: ${reason}`);
    audit(user!.id, 'emp_cancel', 'emp_delivery', d.id, reason);
    notifySender(d, 'Entrega cancelada pela central', reason);
    if (d.driver_id) notify(d.driver_id, 'emp_update', 'Entrega cancelada pela central', { body: reason, url: '/emp/motorista' });
    json(res, 200, { ok: true });
  }),

  /**
   * Decisão da central sobre entrega em análise:
   *  - retomar: volta para onde estava (em transporte ou no destino);
   *  - devolver: o motociclista leva de volta ao remetente, que confirma no app.
   * A encomenda nunca fica sem responsável.
   */
  route('POST /api/emp/admin/deliveries/:id/resolve', 'any', async ({ req, res, user, params }) => {
    requireEmpAdmin(user);
    const d = getDelivery(params.id);
    const b = await readBody(req);
    const decision = reqStr(b.decision, 'decisão registrada', 1000);
    const action = b.action;
    if (action === 'retomar') {
      transition(d.id, 'em_analise', { status: d.prev_status || 'em_transporte', prev_status: null });
      empEvent(d.id, 'retomada', user, decision);
      if (d.driver_id) notify(d.driver_id, 'emp_update', 'A central liberou a entrega', { body: decision, url: '/emp/motorista' });
    } else if (action === 'devolver') {
      transition(d.id, ['em_analise', 'em_transporte', 'no_destino'], { status: 'em_devolucao' });
      empEvent(d.id, 'em_devolucao', user, decision);
      if (d.driver_id) notify(d.driver_id, 'emp_update', 'Devolver a encomenda ao remetente', { body: decision, url: '/emp/motorista' });
      notifySender(d, 'Sua encomenda vai voltar', 'O motociclista vai devolver a encomenda. Confirme no app quando receber.');
    } else {
      throw new ApiError(400, 'Escolha: retomar a entrega ou devolver ao remetente.');
    }
    db.prepare(`UPDATE emp_issues SET status = 'resolvida', resolution = ?, resolved_at = ?, resolved_by = ?
      WHERE delivery_id = ? AND status = 'aberta'`).run(decision, now(), user!.id, d.id);
    audit(user!.id, 'emp_resolve', 'emp_delivery', d.id, `${action}: ${decision}`);
    json(res, 200, { ok: true });
  }),

  /** Anotação/decisão administrativa: entra no histórico (que não se apaga). */
  route('POST /api/emp/admin/deliveries/:id/note', 'any', async ({ req, res, user, params }) => {
    requireEmpAdmin(user);
    const d = getDelivery(params.id);
    const b = await readBody(req);
    const text = reqStr(b.text, 'anotação', 1000);
    empEvent(d.id, 'nota_central', user, text);
    audit(user!.id, 'emp_note', 'emp_delivery', d.id, text);
    json(res, 201, { ok: true });
  }),

  /**
   * Procedimento administrativo: novo código de ENTREGA (o anterior deixa de
   * valer), mostrado uma vez à central para repassar ao destinatário.
   */
  route('POST /api/emp/admin/deliveries/:id/delivery-code', 'any', async ({ req, res, user, params }) => {
    requireEmpAdmin(user);
    const d = getDelivery(params.id);
    const b = await readBody(req);
    const reason = reqStr(b.reason, 'motivo', 300);
    const open = ['aguardando_motorista', 'motorista_a_caminho', 'no_local_retirada', 'em_transporte', 'no_destino', 'em_analise'];
    if (!open.includes(d.status)) throw new ApiError(409, 'A entrega já foi encerrada.');
    let code = newCode();
    while (codeMatches(d.id, 'retirada', code, d.pickup_code_hash)) code = newCode();
    const exp = now() + codeTtlMs();
    transition(d.id, open, { delivery_code_hash: codeHash(d.id, 'entrega', code), delivery_code_expires: exp, delivery_attempts: 0, delivery_locked_until: null });
    empEvent(d.id, 'codigo_entrega_novo', user, `central: ${reason}`);
    audit(user!.id, 'emp_delivery_code', 'emp_delivery', d.id, reason);
    json(res, 200, { delivery_code_once: code, expires_at: exp });
  }),
];
