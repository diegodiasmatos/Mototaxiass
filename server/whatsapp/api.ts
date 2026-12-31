/**
 * WhatsApp Business Platform (Cloud API oficial da Meta) — envio, mídia e
 * assinatura do webhook.
 *
 * Chaves (central → 💬 WhatsApp, cifradas no banco; ou variáveis de ambiente):
 *  - WA_PHONE_NUMBER_ID  id do número da VAIRO na Meta
 *  - WA_ACCESS_TOKEN     token permanente de usuário do sistema
 *  - WA_APP_SECRET       segredo do app (confere a assinatura do webhook)
 *  - WA_VERIFY_TOKEN     texto combinado para a Meta validar o webhook
 *
 * Números que começam com "sim" são do simulador da central: nada vai para a
 * Meta, a mensagem só fica registrada (e não gera custo).
 */
import crypto from 'node:crypto';
import { db, getCredential, getSetting, setSetting } from '../db.ts';
import { id, now } from '../util.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';

export const WA_CREDENTIALS = ['WA_PHONE_NUMBER_ID', 'WA_ACCESS_TOKEN', 'WA_APP_SECRET', 'WA_VERIFY_TOKEN'] as const;

export const WA_DEFAULTS: Record<string, string> = {
  wa_enabled: '0',                    // 1 = atende de verdade pelo número oficial
  wa_driver_mode: 'whatsapp',         // chamar mototaxista pelo WhatsApp: whatsapp (só corridas do WhatsApp), todas, desligado
  wa_driver_fallback_s: '45',         // sem aceite no app depois disso, chama pelo WhatsApp (sem ninguém online: na hora)
  wa_driver_max: '10',                // quantos mototaxistas chamar por corrida
  wa_driver_radius_km: '30',          // só chama quem está (última posição) até esta distância do embarque
  wa_reminder_min: '4',               // cliente parado no meio do pedido: chama 1 vez depois disso (0 = nunca)
  wa_driver_template: 'nova_corrida_vairo', // modelo aprovado na Meta (para quem não falou com a VAIRO nas últimas 24 h)
  wa_template_lang: 'pt_BR',
  wa_support_phone: '4488285423',     // atendimento humano: o robô passa este número quando o cliente não consegue pedir
};
export function waSetting(key: string): string {
  const v = getSetting(key);
  return v === '' || v === undefined || v === null ? (WA_DEFAULTS[key] ?? '') : v;
}
export function waEnabled(): boolean { return waSetting('wa_enabled') === '1'; }
export function isSim(phone: string): boolean { return phone.startsWith('sim'); }

/** Confere X-Hub-Signature-256 (HMAC do corpo com o segredo do app). */
export function verifySignature(raw: Buffer, header: string | undefined): boolean {
  const secret = getCredential('WA_APP_SECRET');
  if (!secret || !header || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(header.slice(7));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------
// Mensagens de saída
// ---------------------------------------------------------------

export type OutMsg =
  | { text: string }
  | { buttons: { body: string; buttons: { id: string; title: string }[] } }
  | { list: { body: string; button: string; rows: { id: string; title: string; description?: string }[] } }
  | { location_request: string }
  | { location: { lat: number; lng: number; name?: string; address?: string } }
  | { image: { png_base64: string; caption?: string } }
  | { template: { name: string; lang: string; params: string[]; buttons?: string[] } };

/** Texto que a central vê no histórico (e o simulador mostra). */
function summary(m: OutMsg): { type: string; body: string } {
  if ('text' in m) return { type: 'text', body: m.text };
  if ('buttons' in m) return { type: 'buttons', body: m.buttons.body };
  if ('list' in m) return { type: 'list', body: m.list.body };
  if ('location_request' in m) return { type: 'location_request', body: m.location_request };
  if ('location' in m) return { type: 'location', body: [m.location.name, m.location.address].filter(Boolean).join(' — ') };
  if ('image' in m) return { type: 'image', body: m.image.caption || '[imagem]' };
  return { type: 'template', body: `[modelo ${m.template.name}] ${m.template.params.join(' | ')}` };
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function graphBody(to: string, m: OutMsg, mediaId?: string): any {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
  if ('text' in m) return { ...base, type: 'text', text: { body: cut(m.text, 4096), preview_url: true } };
  if ('buttons' in m) {
    return { ...base, type: 'interactive', interactive: {
      type: 'button', body: { text: cut(m.buttons.body, 1024) },
      action: { buttons: m.buttons.buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: cut(b.title, 20) } })) },
    } };
  }
  if ('list' in m) {
    return { ...base, type: 'interactive', interactive: {
      type: 'list', body: { text: cut(m.list.body, 1024) },
      action: { button: cut(m.list.button, 20), sections: [{ title: 'Opções', rows: m.list.rows.slice(0, 10).map(r => ({
        id: r.id, title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}),
      })) }] },
    } };
  }
  if ('location_request' in m) {
    return { ...base, type: 'interactive', interactive: {
      type: 'location_request_message', body: { text: cut(m.location_request, 1024) }, action: { name: 'send_location' },
    } };
  }
  if ('location' in m) {
    return { ...base, type: 'location', location: {
      latitude: m.location.lat, longitude: m.location.lng, name: m.location.name, address: m.location.address,
    } };
  }
  if ('image' in m) return { ...base, type: 'image', image: { id: mediaId, caption: m.image.caption } };
  const comps: any[] = [{ type: 'body', parameters: m.template.params.map(t => ({ type: 'text', text: cut(t, 900) })) }];
  (m.template.buttons || []).forEach((payload, i) => comps.push({
    type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload }],
  }));
  return { ...base, type: 'template', template: { name: m.template.name, language: { code: m.template.lang }, components: comps } };
}

async function uploadPng(base64: string): Promise<string> {
  const fd = new FormData();
  fd.append('messaging_product', 'whatsapp');
  fd.append('type', 'image/png');
  fd.append('file', new Blob([Buffer.from(base64, 'base64')], { type: 'image/png' }), 'pix.png');
  const r = await fetch(`${GRAPH}/${getCredential('WA_PHONE_NUMBER_ID')}/media`, {
    method: 'POST', headers: { Authorization: `Bearer ${getCredential('WA_ACCESS_TOKEN')}` }, body: fd,
    signal: AbortSignal.timeout(15000),
  });
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw new Error(d?.error?.message || `envio de imagem recusado (HTTP ${r.status})`);
  return d.id;
}

/**
 * Envia (ou, no simulador, só registra). Nunca lança: falha fica registrada
 * com o motivo, para a central ver. Devolve true se saiu.
 */
export async function waSend(phone: string, m: OutMsg, byUser?: string): Promise<boolean> {
  return (await waSendResult(phone, m, byUser)).ok;
}

/**
 * Envios para o mesmo número saem um de cada vez, na ordem: sem isso, uma
 * mensagem curta podia chegar antes da anterior (ex.: o QR do Pix depois do
 * texto, "Para onde vamos?" antes de "✅ Embarque") e a conversa parecia errada.
 */
const _sendChains = new Map<string, Promise<unknown>>();

/** Como waSend, mas devolve também o motivo quando a Meta recusa. */
export function waSendResult(phone: string, m: OutMsg, byUser?: string): Promise<{ ok: boolean; error?: string }> {
  // registra na hora (a central e o simulador veem na ordem certa); o envio à Meta entra na fila do número
  const mid = id('wam');
  const s = summary(m);
  db.prepare(`INSERT INTO wa_messages (id, phone, direction, type, body, payload, status, by_user, at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(mid, phone, 'out', s.type, s.body, JSON.stringify(m).slice(0, 20000),
    isSim(phone) ? 'simulado' : 'enviando', byUser ?? null, now());
  if (isSim(phone)) return Promise.resolve({ ok: true });
  const prev = _sendChains.get(phone) || Promise.resolve();
  const next = prev.catch(() => { }).then(() => sendNow(mid, phone, m));
  _sendChains.set(phone, next);
  void next.finally(() => { if (_sendChains.get(phone) === next) _sendChains.delete(phone); });
  return next;
}

async function sendNow(mid: string, phone: string, m: OutMsg): Promise<{ ok: boolean; error?: string }> {
  const fail = (why: string) => {
    db.prepare(`UPDATE wa_messages SET status = 'falhou', error = ? WHERE id = ?`).run(why.slice(0, 300), mid);
    console.error(`[whatsapp] envio para …${phone.slice(-4)} falhou: ${why}`);
    return { ok: false, error: why.slice(0, 300) };
  };
  const phoneId = getCredential('WA_PHONE_NUMBER_ID'), token = getCredential('WA_ACCESS_TOKEN');
  if (!phoneId || !token) return fail('WhatsApp não configurado (número e token).');
  try {
    const mediaId = 'image' in m ? await uploadPng(m.image.png_base64) : undefined;
    const r = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(graphBody(phone, m, mediaId)),
      signal: AbortSignal.timeout(15000),
    });
    const d: any = await r.json().catch(() => ({}));
    if (!r.ok) return fail(d?.error?.message || `HTTP ${r.status}`);
    db.prepare(`UPDATE wa_messages SET status = 'enviado', wa_id = ? WHERE id = ?`).run(d?.messages?.[0]?.id ?? null, mid);
    return { ok: true };
  } catch (e: any) {
    return fail(e?.message || String(e));
  }
}

/** Confere o número e o token na Meta (para o botão "Testar" da central). */
export async function waCheck(): Promise<{ ok: boolean; detail: string }> {
  const phoneId = getCredential('WA_PHONE_NUMBER_ID'), token = getCredential('WA_ACCESS_TOKEN');
  if (!phoneId || !token) return { ok: false, detail: 'Preencha o ID do número e o token.' };
  try {
    const r = await fetch(`${GRAPH}/${phoneId}?fields=display_phone_number,verified_name,quality_rating`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    });
    const d: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, detail: d?.error?.message || `HTTP ${r.status}` };
    // número da VAIRO (o app do mototaxista usa para "Receber corridas no WhatsApp")
    const digits = String(d.display_phone_number || '').replace(/\D/g, '');
    if (digits.length >= 10) setSetting('wa_display_phone', digits);
    return { ok: true, detail: `${d.verified_name || 'Número'} · ${d.display_phone_number || phoneId} · qualidade ${d.quality_rating || '—'}` };
  } catch (e: any) {
    return { ok: false, detail: `Sem resposta da Meta: ${e?.message || e}` };
  }
}
