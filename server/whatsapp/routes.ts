/**
 * Corridas pelo WhatsApp — webhook da Meta e rotas da central.
 */
import { db, audit, getCredential, setCredential, credentialSource, setSetting } from '../db.ts';
import { ApiError, json, maskSecret, now, readBody, readRawBody, reqStr } from '../util.ts';
import { route, type Route } from '../router.ts';
import { WA_CREDENTIALS, WA_DEFAULTS, isSim, verifySignature, waCheck, waEnabled, waSend, waSetting } from './api.ts';
import { handleInbound, setSession, type Inbound } from './bot.ts';
import { WA_TEXTS, setWaText, waText, waTextOverride } from './messages.ts';

/** Uma fila por número: mensagens do mesmo cliente são tratadas em ordem. */
const queues = new Map<string, Promise<void>>();
function enqueue(m: Inbound): Promise<void> {
  const prev = queues.get(m.phone) || Promise.resolve();
  const next = prev.then(() => handleInbound(m)).catch(e => console.error('[whatsapp] mensagem:', e?.message || e));
  queues.set(m.phone, next);
  next.finally(() => { if (queues.get(m.phone) === next) queues.delete(m.phone); });
  return next;
}

/** Converte o corpo do webhook da Meta nas mensagens que o robô entende. */
export function parseWebhook(body: any): Inbound[] {
  const out: Inbound[] = [];
  for (const entry of body?.entry || []) {
    for (const change of entry?.changes || []) {
      const v = change?.value || {};
      const names = new Map<string, string>((v.contacts || []).map((c: any) => [String(c.wa_id), c.profile?.name]));
      for (const st of v.statuses || []) {
        if (st?.id) db.prepare('UPDATE wa_messages SET status = ? WHERE wa_id = ?').run(String(st.status || '').slice(0, 20), String(st.id));
      }
      for (const msg of v.messages || []) {
        const phone = String(msg.from || '').replace(/\D/g, '');
        if (!phone) continue;
        const base = { phone, name: names.get(phone) || undefined, waId: msg.id ? String(msg.id) : undefined };
        if (msg.type === 'text') out.push({ ...base, type: 'text', text: String(msg.text?.body || '').slice(0, 1000) });
        else if (msg.type === 'location') {
          out.push({ ...base, type: 'location', lat: Number(msg.location?.latitude), lng: Number(msg.location?.longitude),
            address: [msg.location?.name, msg.location?.address].filter(Boolean).join(' — ') || undefined });
        } else if (msg.type === 'interactive') {
          const r = msg.interactive?.button_reply || msg.interactive?.list_reply;
          if (r) out.push({ ...base, type: 'button', buttonId: String(r.id), buttonTitle: String(r.title || '') });
        } else if (msg.type === 'button') {
          out.push({ ...base, type: 'button', buttonId: String(msg.button?.payload || ''), buttonTitle: String(msg.button?.text || '') });
        } else {
          out.push({ ...base, type: 'other', raw: String(msg.type || 'unknown') });
        }
      }
    }
  }
  return out;
}

/** Valores de exemplo para a prévia dos textos na central. */
const SAMPLE: Record<string, string> = {
  nome: 'Maria', cidade: 'Assis Chateaubriand', termos: 'https://assis-mototaxi.fly.dev/termos',
  privacidade: 'https://assis-mototaxi.fly.dev/privacidade', endereco: 'Praça da Matriz, Centro', busca: 'rua das flores',
  distancia: '2,4 km', precos: '• Econômica: *R$ 8,00*\n• Prioridade: *R$ 9,50*', motoristas: '🟢 3 mototaxista(s) online agora.',
  quantidade: '3', categoria: 'Econômica', preco: 'R$ 8,00', valor: 'R$ 8,00', motorista: 'João', avaliacao: '⭐ 4.9',
  moto: 'Honda CG 160 Preta', placa: 'ABC1D23', tempo: '⏱️ Chega em cerca de 4 min.', minutos: '4', codigo: '4821',
  pagamento: '💵 Pagamento: *R$ 8,00 em dinheiro* direto ao mototaxista.', motivo: 'Nenhum mototaxista disponível no momento.',
  situacao: 'O mototaxista está a caminho.', cliente: 'Maria', embarque: 'Praça da Matriz, Centro',
  mapa: 'https://maps.google.com/?q=-24.41,-53.52', destino: 'Rodoviária', link: 'https://assis-mototaxi.fly.dev/motorista',
};

const DRIVER_MODES = ['whatsapp', 'todas', 'desligado'];

export const whatsappRoutes: Route[] = [

  // ---------------- webhook da Meta ----------------

  /** Verificação do webhook (a Meta chama ao cadastrar a URL). */
  route('GET /api/webhooks/whatsapp', null, ({ res, query }) => {
    const token = getCredential('WA_VERIFY_TOKEN');
    if (query.get('hub.mode') === 'subscribe' && token && query.get('hub.verify_token') === token) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(String(query.get('hub.challenge') || ''));
      return;
    }
    json(res, 403, { error: 'Verificação recusada.' });
  }),

  /** Mensagens recebidas. Só com a assinatura da Meta válida. */
  route('POST /api/webhooks/whatsapp', null, async ({ req, res }) => {
    const raw = await readRawBody(req, 1024 * 1024);
    if (!verifySignature(raw, String(req.headers['x-hub-signature-256'] || ''))) {
      json(res, 401, { error: 'assinatura inválida' });
      return;
    }
    json(res, 200, { ok: true });              // a Meta quer resposta rápida
    if (!waEnabled()) return;                   // desligado na central: ignora
    let body: any = {};
    try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
    for (const m of parseWebhook(body)) void enqueue(m);
  }),

  // ---------------- central ----------------

  route('GET /api/admin/whatsapp', 'admin', ({ res, req }) => {
    const base = (getCredential('PUBLIC_URL') || process.env.PUBLIC_URL || `https://${req.headers.host}`).replace(/\/$/, '');
    const conversations = db.prepare(`SELECT s.phone, s.state, s.human, s.updated_at, c.name, c.blocked, c.user_id,
        (SELECT body FROM wa_messages m WHERE m.phone = s.phone ORDER BY at DESC LIMIT 1) last_body
      FROM wa_sessions s LEFT JOIN wa_contacts c ON c.phone = s.phone
      ORDER BY s.human DESC, s.updated_at DESC LIMIT 60`).all();
    const day = now() - 24 * 3600_000;
    json(res, 200, {
      enabled: waEnabled(),
      webhook_url: `${base}/api/webhooks/whatsapp`,
      credentials: Object.fromEntries(WA_CREDENTIALS.map(k => {
        const v = getCredential(k);
        return [k, { filled: !!v, value: maskSecret(v), source: credentialSource(k) }];
      })),
      settings: Object.fromEntries(Object.keys(WA_DEFAULTS).map(k => [k, waSetting(k)])),
      stats: {
        contacts: (db.prepare(`SELECT COUNT(*) c FROM wa_contacts WHERE phone NOT LIKE 'sim%'`).get() as any).c,
        messages_24h: (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE at > ? AND phone NOT LIKE 'sim%'`).get(day) as any).c,
        out_24h: (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE at > ? AND direction = 'out' AND phone NOT LIKE 'sim%' AND status <> 'falhou'`).get(day) as any).c,
        failed_24h: (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE at > ? AND status = 'falhou'`).get(day) as any).c,
        waiting_human: (db.prepare('SELECT COUNT(*) c FROM wa_sessions WHERE human = 1').get() as any).c,
        rides_30d: (db.prepare(`SELECT COUNT(*) c FROM rides r JOIN wa_contacts c ON c.user_id = r.passenger_id
          WHERE c.phone NOT LIKE 'sim%' AND r.requested_at > ?`).get(now() - 30 * 86400_000) as any).c,
      },
      conversations,
    });
  }),

  route('PUT /api/admin/whatsapp', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const changed: string[] = [];
    for (const k of WA_CREDENTIALS) {
      const v = b.credentials?.[k];
      if (v === undefined || v === null || String(v).startsWith('••••')) continue;
      const value = String(v).trim();
      if (value && !/^[A-Za-z0-9_\-.|]{4,400}$/.test(value)) throw new ApiError(400, `Valor inválido em ${k}.`);
      setCredential(k, value, user!.id);
      changed.push(`${k} ${value ? 'definido' : 'removido'}`);
    }
    const s = b.settings || {};
    const check: Record<string, (v: string) => boolean> = {
      wa_enabled: v => ['0', '1'].includes(v),
      wa_driver_mode: v => DRIVER_MODES.includes(v),
      wa_driver_fallback_s: v => /^\d{1,3}$/.test(v) && Number(v) <= 600,
      wa_driver_max: v => /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= 50,
      wa_driver_radius_km: v => /^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 300,
      wa_driver_template: v => /^[a-z0-9_]{0,512}$/.test(v),
      wa_template_lang: v => /^[a-z]{2}(_[A-Z]{2})?$/.test(v),
      wa_support_phone: v => v === '' || /^\d{10,13}$/.test(v),
    };
    for (const k of Object.keys(WA_DEFAULTS)) {
      if (s[k] === undefined) continue;
      const v = k === 'wa_support_phone' ? String(s[k]).replace(/\D/g, '') : String(s[k]).trim();
      if (!check[k](v)) throw new ApiError(400, `Valor inválido em ${k}.`);
      if (k === 'wa_enabled' && v === '1' && !(getCredential('WA_PHONE_NUMBER_ID') && getCredential('WA_ACCESS_TOKEN') && getCredential('WA_APP_SECRET'))) {
        throw new ApiError(400, 'Para ligar, salve antes o ID do número, o token e o segredo do app.');
      }
      setSetting(k, k === 'wa_support_phone' && !v ? 'nenhum' : v);   // vazio = não passar número (sem cair no padrão)
      changed.push(`${k}=${v}`);
    }
    if (changed.length) audit(user!.id, 'whatsapp_config', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true, changed });
  }),

  /** Textos do robô: padrão, personalizado e um exemplo preenchido. */
  route('GET /api/admin/whatsapp/messages', 'admin', ({ res }) => {
    json(res, 200, { messages: WA_TEXTS.map(t => ({
      key: t.key, group: t.group, label: t.label, vars: t.vars, default: t.text,
      custom: waTextOverride(t.key), preview: waText(t.key, SAMPLE),
    })), sample: SAMPLE });
  }),

  route('PUT /api/admin/whatsapp/messages', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const msgs = b.messages && typeof b.messages === 'object' ? b.messages : null;
    if (!msgs) throw new ApiError(400, 'Nada para salvar.');
    const keys = Object.keys(msgs);
    if (keys.length > WA_TEXTS.length) throw new ApiError(400, 'Mensagens demais.');
    // valida tudo antes de salvar qualquer uma
    for (const k of keys) {
      if (!WA_TEXTS.some(t => t.key === k)) throw new ApiError(400, `Mensagem desconhecida: ${k}`);
      if (typeof msgs[k] !== 'string') throw new ApiError(400, 'Texto inválido.');
    }
    const before = Object.fromEntries(keys.map(k => [k, waTextOverride(k)]));
    try { for (const k of keys) setWaText(k, msgs[k]); }
    catch (e: any) {
      for (const k of keys) setWaText(k, before[k]);   // tudo ou nada
      throw new ApiError(400, e?.message || 'Texto inválido.');
    }
    const changed = keys.filter(k => before[k] !== waTextOverride(k));
    if (changed.length) audit(user!.id, 'whatsapp_textos', 'settings', undefined, changed.join(', '));
    json(res, 200, { ok: true, changed });
  }),

  /** Diagnóstico: cada mototaxista recebe ou não a chamada pelo WhatsApp, e por quê. */
  route('GET /api/admin/whatsapp/driver-diagnostics', 'admin', async ({ res }) => {
    const { driverDiagnostics } = await import('./bot.ts');
    json(res, 200, { drivers: driverDiagnostics(), template: waSetting('wa_driver_template'), radius_km: waSetting('wa_driver_radius_km') });
  }),

  /** Manda uma chamada de teste para um mototaxista e devolve a resposta da Meta. */
  route('POST /api/admin/whatsapp/test-driver-call/:id', 'admin', async ({ res, user, params }) => {
    if (!waEnabled()) throw new ApiError(409, 'Ligue o atendimento do WhatsApp antes de testar.');
    const { testDriverCall } = await import('./bot.ts');
    const r = await testDriverCall(params.id);
    audit(user!.id, 'whatsapp_teste_chamada', 'driver', params.id, r.ok ? `ok (${r.via})` : `falhou: ${r.error}`);
    json(res, 200, r);
  }),

  /** Últimas chamadas aos mototaxistas pelo WhatsApp (e por que não chegaram). */
  route('GET /api/admin/whatsapp/driver-calls', 'admin', ({ res }) => {
    const calls = db.prepare(`SELECT o.ride_id, o.sent_at, o.status, o.via, o.dist_m, o.error, o.phone, u.name driver_name,
        r.origin_text, r.status ride_status
      FROM wa_driver_offers o LEFT JOIN users u ON u.id = o.driver_id LEFT JOIN rides r ON r.id = o.ride_id
      WHERE o.phone NOT LIKE 'sim%' ORDER BY o.sent_at DESC LIMIT 80`).all();
    const day = now() - 24 * 3600_000;
    const failed = db.prepare(`SELECT error, COUNT(*) n FROM wa_driver_offers WHERE status = 'falhou' AND sent_at > ? AND phone NOT LIKE 'sim%'
      GROUP BY error ORDER BY n DESC LIMIT 3`).all(day);
    const stats = db.prepare(`SELECT COUNT(*) total, SUM(CASE WHEN status = 'falhou' THEN 1 ELSE 0 END) falhas,
        SUM(CASE WHEN via = 'modelo' THEN 1 ELSE 0 END) por_modelo FROM wa_driver_offers WHERE sent_at > ? AND phone NOT LIKE 'sim%'`).get(day);
    json(res, 200, { calls, failed, stats });
  }),

  route('POST /api/admin/whatsapp/check', 'admin', async ({ res }) => {
    json(res, 200, await waCheck());
  }),

  route('GET /api/admin/whatsapp/conversations/:phone', 'admin', ({ res, params }) => {
    const phone = params.phone;
    const messages = db.prepare(`SELECT id, direction, type, body, payload, status, error, by_user, at FROM wa_messages
      WHERE phone = ? ORDER BY at DESC, rowid DESC LIMIT 200`).all(phone).reverse();
    json(res, 200, {
      contact: db.prepare('SELECT * FROM wa_contacts WHERE phone = ?').get(phone) ?? null,
      session: db.prepare('SELECT * FROM wa_sessions WHERE phone = ?').get(phone) ?? null,
      messages,
    });
  }),

  /** Atendimento humano: a central responde. Só dentro da janela de 24 h (regra da Meta). */
  route('POST /api/admin/whatsapp/conversations/:phone/send', 'admin', async ({ req, res, user, params }) => {
    const phone = params.phone;
    const b = await readBody(req);
    const textIn = reqStr(b.text, 'mensagem', 2000);
    const c = db.prepare('SELECT last_in_at FROM wa_contacts WHERE phone = ?').get(phone) as any;
    if (!c) throw new ApiError(404, 'Conversa não encontrada.');
    if (!isSim(phone) && (!c.last_in_at || now() - c.last_in_at > 24 * 3600_000)) {
      throw new ApiError(409, 'Passaram 24 h desde a última mensagem do cliente: a Meta só permite mensagem por modelo aprovado.');
    }
    db.prepare(`INSERT INTO wa_sessions (phone, state, human, updated_at) VALUES (?, 'inicio', 1, ?)
      ON CONFLICT(phone) DO UPDATE SET human = 1, updated_at = excluded.updated_at`).run(phone, now());
    const ok = await waSend(phone, { text: textIn }, user!.id);
    audit(user!.id, 'whatsapp_reply', 'whatsapp', phone.slice(-4), textIn.slice(0, 120));
    json(res, ok ? 200 : 502, ok ? { ok: true } : { error: 'A Meta recusou o envio. Veja o motivo na conversa.' });
  }),

  /** Encerra o atendimento: o robô volta a responder. */
  route('POST /api/admin/whatsapp/conversations/:phone/resolve', 'admin', ({ res, user, params }) => {
    db.prepare('UPDATE wa_sessions SET human = 0, updated_at = ? WHERE phone = ?').run(now(), params.phone);
    audit(user!.id, 'whatsapp_resolve', 'whatsapp', params.phone.slice(-4));
    json(res, 200, { ok: true });
  }),

  route('POST /api/admin/whatsapp/conversations/:phone/block', 'admin', async ({ req, res, user, params }) => {
    const b = await readBody(req);
    const blocked = b.blocked ? 1 : 0;
    db.prepare('UPDATE wa_contacts SET blocked = ? WHERE phone = ?').run(blocked, params.phone);
    audit(user!.id, blocked ? 'whatsapp_block' : 'whatsapp_unblock', 'whatsapp', params.phone.slice(-4));
    json(res, 200, { ok: true });
  }),

  /**
   * Simulador: a central conversa com o robô como se fosse um cliente (ou um
   * mototaxista, usando o telefone do cadastro dele). Nada vai para a Meta.
   */
  route('POST /api/admin/whatsapp/simulate', 'admin', async ({ req, res }) => {
    const b = await readBody(req);
    const digits = String(b.phone || '').replace(/\D/g, '').slice(0, 15);
    if (digits.length < 10) throw new ApiError(400, 'Informe um número de teste com DDD (ex.: 44999990000).');
    const phone = 'sim' + (digits.startsWith('55') ? digits : '55' + digits);
    const base: Inbound = { phone, name: typeof b.name === 'string' ? b.name.slice(0, 60) : undefined, waId: `sim-${now()}-${Math.random()}`, type: 'other' };
    if (b.reset === true) {
      db.prepare('DELETE FROM wa_sessions WHERE phone = ?').run(phone);
      json(res, 200, { ok: true, phone }); return;
    }
    if (typeof b.button_id === 'string') await enqueue({ ...base, type: 'button', buttonId: b.button_id, buttonTitle: String(b.button_title || '') });
    else if (Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lng)) && b.lat !== undefined) {
      await enqueue({ ...base, type: 'location', lat: Number(b.lat), lng: Number(b.lng), address: typeof b.address === 'string' ? b.address : undefined });
    } else await enqueue({ ...base, type: 'text', text: reqStr(b.text, 'mensagem', 1000) });
    json(res, 200, { ok: true, phone });
  }),
];

export { setSession };
