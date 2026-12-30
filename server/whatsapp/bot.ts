/**
 * Corridas pelo WhatsApp — o robô.
 *
 * Passageiro: oi → aceita os Termos → envia a localização (ou digita) →
 * destino → categoria/preço → Pix ou dinheiro → a corrida entra na VAIRO
 * pelas MESMAS funções do app (createQuotes/createRideFromQuote): preço,
 * tarifa noturna, Pix do Mercado Pago, despacho, código de embarque.
 * Os avisos da corrida (aceite, chegada, conclusão…) chegam ao WhatsApp por
 * um ouvinte das notificações do app.
 *
 * Mototaxista: recebe a corrida no app como sempre. Se ninguém estiver
 * online ou ninguém aceitar a tempo, a VAIRO chama pelo WhatsApp do
 * cadastro; o botão [Aceitar] passa pelo mesmo aceite atômico do app.
 */
import { db } from '../db.ts';
import { ApiError, hashPassword, haversineM, id, now } from '../util.ts';
import type { SessionUser } from '../router.ts';
import {
  BUSY_STATES, cancelRide, createQuotes, createRideFromQuote, eligibleDrivers, ensureBoardingCode,
  finalizeRide, getRide, releaseRideForDispatch, rideEvent,
} from '../rides.ts';
import { acceptRide } from '../drivers.ts';
import { recordTermsAcceptance } from '../account.ts';
import { notify, notifyAdmins, onNotify, sseSend } from '../notify.ts';
import { availableMethods, driverBalance, getPaymentByRide, isReleasable, syncPayment } from '../payments.ts';
import { splitCommission, allFares } from '../fares.ts';
import { getSetting, getSettingNum } from '../db.ts';
import { isSim, waEnabled, waSend, waSendResult, waSetting, type OutMsg } from './api.ts';
import { waText } from './messages.ts';
import { chargeOf } from '../coupons.ts';

// ---------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------

const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
const norm = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const ACTIVE = ['pending_payment', 'requested', 'accepted', 'in_progress', 'awaiting_confirmation', 'disputed'];
const SESSION_TTL = 6 * 3600_000;        // pedido parado há mais que isso recomeça do zero
const HUMAN_TTL = 30 * 60_000;           // atendente sem responder por 30 min: o robô volta
/** Respostas curtas que não são pedido ("ok", "obrigado", "?"): não recomeçam o pedido sozinhas. */
const ACK = /^(ok+|okay|blz|beleza|obrigad[oa]|obg|vlw|valeu|sim|nao|ta|tá|certo|entendi|show|top|massa|\?+|!+|\.+|kk+|haha+|rs+|tchau|ate mais|boa)$/;

/** DDD + 8 últimos dígitos: casa o número do WhatsApp com o do cadastro (com ou sem o 9). */
export function phoneKey(p: string | null | undefined): string | null {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  if (d.length < 10) return null;
  return d.slice(0, 2) + d.slice(-8);
}
/** Número do cadastro → formato do WhatsApp (55 + DDD + número). */
export function toWaPhone(p: string): string | null {
  let d = String(p || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  if (!d.startsWith('55') || d.length <= 11) d = '55' + d;
  return d;
}

function say(phone: string, m: OutMsg): void { void waSend(phone, m); }
function text(phone: string, t: string): void { say(phone, { text: t }); }

/** Primeiro nome do contato (do perfil do WhatsApp ou da conta). */
function nomeOf(phone: string): string {
  const c = db.prepare(`SELECT c.name, u.name uname FROM wa_contacts c LEFT JOIN users u ON u.id = c.user_id WHERE c.phone = ?`).get(phone) as any;
  const n = cleanName(String(c?.name || c?.uname || ''));
  return n && n.toLowerCase() !== 'cliente whatsapp' ? n.split(' ')[0].slice(0, 30) : '';
}

const NOT_A_NAME = /^(oi+|ola|opa|bom dia|boa tarde|boa noite|sim|nao|ok|blz|beleza|obrigad[oa]|valeu|corrida|moto|mototaxi|cancelar|sair|atendente|ajuda|teste)$/;
/** Palavras que nunca aparecem num nome: a pessoa escreveu uma pergunta ou um pedido. */
const SENTENCE = /\b(corridas?|reais|real|quanto|preco|valor|custa|cobra|taxa|quero|queria|preciso|gostaria|moto|mototaxi|rua|avenida|av|onde|pra|para|ir|vai|vou|tem|aqui|agora|hoje|como|qual|que|voce|vcs?|centro|bairro|perto)\b/;
/** Pergunta de preço ("quanto é?", "a corrida é 6 reais?"). */
const PRICE_Q = /\b(quanto|preco|precos|valor|valores|reais|custa|cobra|tabela|taxa)\b|r\$/;
/**
 * Nome digitado pelo cliente → nome limpo ("maria da silva" → "Maria da Silva").
 * Tira "meu nome é", emojis e números. Vazio se não parece um nome.
 */
export function cleanName(raw: string): string {
  let s = String(raw || '').normalize('NFC').trim()
    .replace(/^(meu nome (é|e)|me chamo|eu me chamo|eu sou|sou (o|a)|sou|aqui (é|e)( o| a)?|pode me chamar de)\s+/i, '');
  s = s.replace(/[^\p{L}\s'.-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter(Boolean);
  const letters = s.replace(/[^\p{L}]/gu, '').length;
  if (letters < 2 || s.length > 60 || words.length > 6 || NOT_A_NAME.test(norm(s))) return '';
  if (/[?$]/.test(String(raw || '')) || SENTENCE.test(norm(s))) return '';
  const SMALL = ['da', 'de', 'do', 'das', 'dos', 'e'];
  if (s === s.toLowerCase() || s === s.toUpperCase()) {
    s = words.map((w, i) => (i > 0 && SMALL.includes(w.toLowerCase()) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
  }
  return s;
}
/** Texto do catálogo (personalizável na central), com o nome do cliente. */
function T(phone: string, key: string, vars: Record<string, any> = {}): string {
  return waText(key, { nome: nomeOf(phone), ...vars });
}
/** Número de atendimento humano (central → WhatsApp). */
export function supportContact(): { telefone: string; link: string } | null {
  const d = String(waSetting('wa_support_phone') || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  const local = d.startsWith('55') && d.length >= 12 ? d.slice(2) : d;
  const num = local.slice(2);
  const telefone = `(${local.slice(0, 2)}) ${num.length === 9 ? num.slice(0, 5) + '-' + num.slice(5) : num.slice(0, 4) + '-' + num.slice(4)}`;
  return { telefone, link: `https://wa.me/55${local}` };
}

/** Passa o número de uma pessoa real (no máximo uma vez a cada 10 min por conversa). */
function offerHuman(phone: string): void {
  const sc = supportContact();
  if (!sc) return;
  const body = T(phone, 'ajuda_humana', sc);
  const recent = db.prepare(`SELECT 1 FROM wa_messages WHERE phone = ? AND direction = 'out' AND body = ? AND at > ?`)
    .get(phone, body, now() - 10 * 60_000);
  if (!recent) text(phone, body);
}

/**
 * Cliente "travado": conta as tentativas que não deram certo (endereço não
 * achado, opção inválida, nome não entendido…). Na 2ª em 10 min, passa o
 * número de atendimento humano.
 */
const _fails = new Map<string, number[]>();
function stuck(phone: string): void {
  const t = now();
  const list = (_fails.get(phone) || []).filter(x => t - x < 10 * 60_000);
  list.push(t);
  _fails.set(phone, list);
  if (list.length >= 2) offerHuman(phone);
}

/**
 * Lembrete que não se repete: se o robô acabou de mandar o mesmo texto
 * (últimos 3 min), fica quieto — evita parecer que manda mensagem sozinho.
 */
/** A última mensagem do robô foi esta mesma, há menos de 3 min? (não repete em seguida) */
function justSaid(phone: string, body: string): boolean {
  const last = db.prepare(`SELECT body, at FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at DESC, rowid DESC LIMIT 1`).get(phone) as any;
  return !!last && last.body === body && now() - last.at < 3 * 60_000;
}

function getContact(phone: string): any { return db.prepare('SELECT * FROM wa_contacts WHERE phone = ?').get(phone); }

/**
 * Cliente parou no meio do pedido (ex.: "Onde você está?" sem resposta):
 * depois de alguns minutos o robô chama uma vez, com o botão e um exemplo
 * de endereço. Só dentro da janela de 24 h (a pessoa escreveu há pouco).
 */
export function remindStalled(): number {
  const mins = Number(waSetting('wa_reminder_min')) || 0;
  if (mins <= 0) return 0;
  const t = now();
  const rows = db.prepare(`SELECT s.phone, s.state, s.data, s.updated_at FROM wa_sessions s
    JOIN wa_contacts c ON c.phone = s.phone
    WHERE s.human = 0 AND c.blocked = 0 AND s.state IN ('nome','origem','destino','origem_opcoes','destino_opcoes','categoria','pagamento')
      AND s.updated_at < ? AND s.updated_at > ?`).all(t - mins * 60_000, t - 60 * 60_000) as any[];
  let sent = 0;
  for (const r of rows) {
    const data = r.data ? JSON.parse(r.data) : {};
    if (data.lembrado) continue;
    const last = db.prepare(`SELECT direction FROM wa_messages WHERE phone = ? ORDER BY at DESC, rowid DESC LIMIT 1`).get(r.phone) as any;
    if (!last || last.direction !== 'out') continue;        // a pessoa respondeu: não é abandono
    data.lembrado = 1;
    db.prepare('UPDATE wa_sessions SET data = ? WHERE phone = ?').run(JSON.stringify(data), r.phone);  // não mexe no updated_at
    const body = T(r.phone, r.state === 'destino' || r.state === 'destino_opcoes' ? 'parado_destino' : r.state === 'origem' || r.state === 'origem_opcoes' ? 'parado_embarque' : 'parado_outros');
    if (r.state === 'origem' || r.state === 'destino') say(r.phone, { location_request: body });
    else text(r.phone, body);
    sent++;
  }
  return sent;
}

function nudge(phone: string, body: string): void {
  const last = db.prepare(`SELECT body, at FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at DESC, rowid DESC LIMIT 1`).get(phone) as any;
  if (last && last.body === body && now() - last.at < 3 * 60_000) return;
  text(phone, body);
}

// ---------------------------------------------------------------
// Contatos, contas e sessões
// ---------------------------------------------------------------

function touchContact(phone: string, name?: string): any {
  const t = now();
  db.prepare(`INSERT INTO wa_contacts (phone, name, last_in_at, created_at) VALUES (?,?,?,?)
    ON CONFLICT(phone) DO UPDATE SET last_in_at = excluded.last_in_at,
      name = CASE WHEN wa_contacts.name_set = 1 THEN wa_contacts.name ELSE COALESCE(excluded.name, wa_contacts.name) END`)
    .run(phone, name ?? null, t, t);
  return db.prepare('SELECT * FROM wa_contacts WHERE phone = ?').get(phone);
}

/** Conta de passageiro do número (criada na primeira corrida). */
function passengerOf(c: any): SessionUser {
  let u = c.user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(c.user_id) as any : null;
  if (!u) {
    const uid = id('usr');
    const display = (c.name || '').trim() || 'Cliente WhatsApp';
    const digits = String(c.phone).replace(/\D/g, '');
    db.prepare(`INSERT INTO users (id, role, name, email, phone, password_hash, created_at)
      VALUES (?, 'passenger', ?, ?, ?, ?, ?)`)
      .run(uid, display.slice(0, 120), `wa-${digits || uid}@whatsapp.vairo.invalid`,
        digits ? `+${digits}` : null, hashPassword(id('pw') + id('pw')), now());
    db.prepare('UPDATE wa_contacts SET user_id = ? WHERE phone = ?').run(uid, c.phone);
    if (c.terms_at) recordTermsAcceptance(uid);
    u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  }
  return { id: u.id, role: 'passenger', name: u.name, email: u.email, phone: u.phone, cpf: null, photo: null, blocked: u.blocked };
}

function getSession(phone: string): { state: string; data: any; human: number; updated_at: number } {
  const s = db.prepare('SELECT * FROM wa_sessions WHERE phone = ?').get(phone) as any;
  if (!s) return { state: 'inicio', data: {}, human: 0, updated_at: 0 };
  return { state: s.state, data: s.data ? JSON.parse(s.data) : {}, human: s.human, updated_at: s.updated_at };
}
export function setSession(phone: string, state: string, data: any = {}, human?: number): void {
  db.prepare(`INSERT INTO wa_sessions (phone, state, data, human, updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(phone) DO UPDATE SET state = excluded.state, data = excluded.data,
      human = COALESCE(?, wa_sessions.human), updated_at = excluded.updated_at`)
    .run(phone, state, JSON.stringify(data), human ?? 0, now(), human ?? null);
}

function activeRideOf(userId: string): any {
  return db.prepare(`SELECT * FROM rides WHERE passenger_id = ? AND status IN (${ACTIVE.map(() => '?').join(',')})
    ORDER BY requested_at DESC LIMIT 1`).get(userId, ...ACTIVE);
}

// ---------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------

export interface Inbound {
  phone: string;
  name?: string;
  waId?: string;
  type: 'text' | 'location' | 'button' | 'other';
  text?: string;
  lat?: number; lng?: number; address?: string;
  buttonId?: string; buttonTitle?: string;
  /** tipo original da Meta (reaction, image, audio, unsupported…) quando type = 'other' */
  raw?: string;
}

/**
 * O que o WhatsApp manda sem o cliente ter escrito nada para o robô
 * (reação com emoji, aviso de sistema, localização em tempo real, conteúdo
 * não suportado…): fica só registrado — o robô não responde.
 */
const SILENT_TYPES = ['reaction', 'unsupported', 'system', 'request_welcome', 'ephemeral', 'errors', 'unknown', 'order'];

/** Registra a mensagem recebida; devolve false se for repetida (a Meta reenvia). */
function logInbound(m: Inbound): boolean {
  try {
    db.prepare(`INSERT INTO wa_messages (id, phone, direction, type, body, payload, wa_id, at) VALUES (?,?,?,?,?,?,?,?)`)
      .run(id('wam'), m.phone, 'in', m.type,
        m.type === 'location' ? `📍 ${m.lat?.toFixed(5)}, ${m.lng?.toFixed(5)}${m.address ? ' · ' + m.address : ''}`
          : m.type === 'button' ? `[${m.buttonTitle || m.buttonId}]` : (m.text ?? `[${m.type}]`),
        JSON.stringify(m).slice(0, 4000), m.waId ?? null, now());
    return true;
  } catch (e: any) {
    if (/UNIQUE/i.test(String(e?.message))) return false;
    throw e;
  }
}

const GREETINGS = /^(oi+e?|ola|opa|eae|e ai|eai|salve|hello|hey|bom dia|boa tarde|boa noite|menu|inicio|comecar|pedir|corrida|quero (uma? )?(corrida|moto|mototaxi|moto taxi)|preciso de (uma? )?(corrida|moto|mototaxi|moto taxi)|tem (moto|mototaxi)|moto|mototaxi|moto taxi)\b/;
const HELP = /^(atendente|humano|falar com (um )?atendente|ajuda|suporte)\b/;

/**
 * Processa uma mensagem recebida (webhook da Meta ou simulador). Qualquer
 * erro vira uma resposta ao cliente — o robô nunca fica mudo.
 */
export async function handleInbound(m: Inbound): Promise<void> {
  if (!logInbound(m)) return;
  try {
    await handleInboundInner(m);
  } catch (e: any) {
    try {
      text(m.phone, e instanceof ApiError ? `⚠️ ${e.message}` : T(m.phone, 'erro'));
      offerHuman(m.phone);
    } catch { /* sem como responder */ }
    if (!(e instanceof ApiError)) console.error('[whatsapp] erro na conversa:', e?.stack || e?.message || e);
  }
}

async function handleInboundInner(m: Inbound): Promise<void> {
  const c = touchContact(m.phone, m.name);
  if (c.blocked) return;
  if (m.type === 'other' && SILENT_TYPES.includes(m.raw || '')) return;

  // mototaxista respondendo a uma chamada de corrida
  if (m.buttonId === 'ACEITAR:TESTE') { text(m.phone, '✅ Teste recebido! As chamadas de corrida da VAIRO vão chegar assim, com o botão *Aceitar*.'); return; }
  if (m.buttonId?.startsWith('ACEITAR:')) { await driverAccept(m.phone, m.buttonId.slice(8)); return; }

  // mototaxista do cadastro mandando mensagem: abre a janela de 24 h para as chamadas
  // (para pedir corrida como passageiro, escreve "passageiro")
  const sessNow = getSession(m.phone);
  if (!sessNow.human && sessNow.state !== 'passageiro_mot') {
    const drv = driverByPhone(m.phone);
    if (drv) {
      if (/^passageiro\b/.test(norm(m.text || ''))) { setSession(m.phone, 'passageiro_mot'); }
      else {
        nudge(m.phone, waText('mot_janela', { nome: String(drv.name || '').split(' ')[0] }));
        return;
      }
    }
  }

  let sess = getSession(m.phone);
  const t = norm(m.text || m.buttonTitle || '');
  if (sess.human) {
    // a central está atendendo; se ninguém respondeu em 30 min, o robô volta
    // (antes o cliente ficava sem resposta para sempre)
    const lastAdmin = (db.prepare(`SELECT MAX(at) at FROM wa_messages WHERE phone = ? AND direction = 'out' AND by_user IS NOT NULL`)
      .get(m.phone) as any)?.at || 0;
    if (now() - Math.max(sess.updated_at || 0, lastAdmin) < HUMAN_TTL) return;
    setSession(m.phone, sess.state, sess.data, 0);
    sess = getSession(m.phone);
  }
  if (HELP.test(t)) { handoff(m.phone, c, 'pediu um atendente'); return; }

  // Primeiro contato: boas-vindas (com os links dos Termos e da Privacidade) e já começa o pedido
  if (!c.terms_at) {
    db.prepare('UPDATE wa_contacts SET terms_at = ? WHERE phone = ?').run(now(), m.phone);
    c.terms_at = now();
    if (c.user_id) recordTermsAcceptance(c.user_id);
    const base = (process.env.PUBLIC_URL || getSetting('public_url') || 'https://assis-mototaxi.fly.dev').replace(/\/$/, '');
    text(m.phone, T(m.phone, 'boas_vindas', { cidade: getSetting('city_name').split('-')[0].trim(), termos: `${base}/termos`, privacidade: `${base}/privacidade` }));
    await startOrder(m.phone, c, m.type === 'location' ? { lat: m.lat, lng: m.lng, address: m.address } : undefined);
    return;
  }

  const user = passengerOf(c);
  const ride = activeRideOf(user.id);
  if (ride) { await duringRide(m, t, user, ride, sess); return; }

  // pergunta de preço em qualquer passo: responde e continua de onde parou
  if (m.type === 'text' && PRICE_Q.test(t) && !/\b(rua|r\.|avenida|av)\b/.test(t)) {
    text(m.phone, priceAnswer(m.phone));
    if (sess.state === 'nome' && !c.name_set) { startOrder(m.phone, c); return; }
    const fresh = sess.updated_at && now() - sess.updated_at <= SESSION_TTL;
    if (fresh && ['origem', 'destino', 'origem_opcoes', 'destino_opcoes'].includes(sess.state)) { repeatStep(m.phone, sess.state); return; }
    if (!fresh || ['inicio', 'termos', 'avaliacao'].includes(sess.state)) { await startOrder(m.phone, c); return; }
    return;
  }

  // botão "Sou Fulano" tocado depois que o robô já seguiu: aceita e repete o passo atual
  if (m.buttonId === 'nome_perfil' && sess.state !== 'nome') {
    const n = cleanName(String(m.buttonTitle || '').replace(/^Sou\s+/i, ''));
    if (n && !c.name_set) saveName(m.phone, c, n);
    repeatStep(m.phone, sess.state, sess.state === 'origem' ? T(m.phone, 'pedir_embarque') : undefined);
    if (!['origem', 'destino', 'origem_opcoes', 'destino_opcoes'].includes(sess.state)) await startOrder(m.phone, getContact(m.phone));
    return;
  }

  // "meu nome é…" a qualquer momento: corrige o nome (o mototaxista vê)
  if (m.type === 'text' && sess.state !== 'nome' && /^(meu nome (e|eh)|me chamo|pode me chamar de)\s+/.test(t)) {
    const n = cleanName(m.text || '');
    if (n) {
      saveName(m.phone, c, n);
      text(m.phone, T(m.phone, 'nome_ok', { nome: n.split(' ')[0] }));
      repeatStep(m.phone, sess.state);
      return;
    }
  }

  // resposta à pergunta do nome
  if (sess.state === 'nome' && !c.name_set && !['cancelar', 'sair'].includes(t)) { await handleName(m, user, sess); return; }

  // avaliação depois da corrida
  if (sess.state === 'avaliacao' && m.buttonId?.startsWith('nota:')) { rate(m.phone, user, sess.data.rideId, Number(m.buttonId.slice(5))); return; }

  // cumprimento ou pedido de corrida: (re)começa o pedido
  if (GREETINGS.test(t)) { await startOrder(m.phone, c); return; }

  const stale = !sess.updated_at || now() - sess.updated_at > SESSION_TTL;
  const idle = stale || sess.state === 'inicio' || sess.state === 'termos' || sess.state === 'avaliacao';

  if (['cancelar', 'sair', 'voltar'].includes(t)) {
    if (!idle) text(m.phone, T(m.phone, 'pedido_cancelado'));
    else nudge(m.phone, T(m.phone, 'dica_inicio'));
    setSession(m.phone, 'inicio');
    return;
  }

  // sem pedido em andamento: localização enviada já vale como embarque;
  // qualquer outra coisa ("?", "ok", figurinha…) não recomeça o pedido sozinha
  if (idle) {
    if (m.type === 'location') {
      if (!c.name_set) { await startOrder(m.phone, c, { lat: m.lat, lng: m.lng, address: m.address }); return; }
      setSession(m.phone, 'origem'); await pickPlace(m, { data: {} }, 'origem'); return;
    }
    // qualquer texto que não seja só "ok/obrigado/?" é intenção de pedir: começa o pedido
    if (m.type === 'text' && t && !ACK.test(t)) { await startOrder(m.phone, c); return; }
    nudge(m.phone, T(m.phone, 'dica_inicio'));
    setSession(m.phone, 'inicio');
    return;
  }

  try {
    switch (sess.state) {
      case 'origem': await pickPlace(m, sess, 'origem'); break;
      case 'origem_opcoes': await choosePlace(m, sess, 'origem'); break;
      case 'destino': await pickPlace(m, sess, 'destino'); break;
      case 'destino_opcoes': await choosePlace(m, sess, 'destino'); break;
      case 'categoria': await chooseCategory(m, sess, user); break;
      case 'pagamento': await choosePayment(m, sess, user); break;
      default: await startOrder(m.phone, c);
    }
  } catch (e: any) {
    text(m.phone, e instanceof ApiError ? `⚠️ ${e.message}` : T(m.phone, 'erro'));
    offerHuman(m.phone);
    if (!(e instanceof ApiError)) console.error('[whatsapp] erro na conversa:', e?.message || e);
  }
}

// ---------------------------------------------------------------
// Pedido da corrida
// ---------------------------------------------------------------

/** Começo do pedido: na primeira vez pergunta o nome; depois, onde o cliente está. */
function startOrder(phone: string, c: any, pendingLoc?: { lat?: number; lng?: number; address?: string }): void | Promise<void> {
  if (c?.name_set) { askOrigin(phone); return; }
  const perfil = cleanName(c?.name || '');
  if (perfil && perfil.toLowerCase() !== 'cliente whatsapp') {
    saveName(phone, c, perfil);
    if (pendingLoc && Number.isFinite(pendingLoc.lat) && Number.isFinite(pendingLoc.lng)) {
      setSession(phone, 'origem');
      return pickPlace({ phone, type: 'location', lat: pendingLoc.lat, lng: pendingLoc.lng, address: pendingLoc.address } as Inbound, { data: {} }, 'origem');
    }
    askOrigin(phone);
    return;
  }
  const body = T(phone, 'pedir_nome');
  if (perfil) {
    say(phone, { buttons: { body, buttons: [{ id: 'nome_perfil', title: `Sou ${perfil.split(' ')[0]}`.slice(0, 20) }] } });
  } else text(phone, body);
  setSession(phone, 'nome', { perfil, pending_loc: pendingLoc ?? null });
}

async function handleName(m: Inbound, user: SessionUser, sess: any): Promise<void> {
  const data = sess.data || {};
  const name = m.buttonId === 'nome_perfil' ? cleanName(data.perfil || '') : m.type === 'text' ? cleanName(m.text || '') : '';
  if (!name) {
    if (m.type === 'location') { data.pending_loc = { lat: m.lat, lng: m.lng, address: m.address }; setSession(m.phone, 'nome', data); }
    nudge(m.phone, T(m.phone, 'nome_invalido'));
    stuck(m.phone);
    return;
  }
  saveName(m.phone, { user_id: user.id }, name);
  text(m.phone, T(m.phone, 'nome_ok', { nome: name.split(' ')[0] }));
  const loc = data.pending_loc;
  if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng)) {
    setSession(m.phone, 'origem');
    await pickPlace({ ...m, type: 'location', lat: loc.lat, lng: loc.lng, address: loc.address }, { data: {} }, 'origem');
    return;
  }
  askOrigin(m.phone);
}

function saveName(phone: string, c: any, name: string): void {
  db.prepare('UPDATE wa_contacts SET name = ?, name_set = 1 WHERE phone = ?').run(name, phone);
  if (c?.user_id) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, c.user_id);
}

/** Tarifa em uma frase, para quem pergunta o preço no meio do pedido. */
function priceAnswer(phone: string): string {
  const fares = allFares();
  const f = fares.find((x: any) => x.category === 'economica') || fares[0];
  if (!f) return T(phone, 'preco_info', { base: '', km: '', por_km: '' }).split('\n')[0];
  const money = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  return T(phone, 'preco_info', { base: money(f.base_cents), km: (f.included_m / 1000).toLocaleString('pt-BR'), por_km: money(f.per_km_cents) });
}

/** Repete o passo atual COM o botão (antes ia só um texto e a pessoa não sabia o que fazer). */
function repeatStep(phone: string, state: string, body?: string): void {
  if (state === 'origem' || state === 'destino') {
    const b = body || T(phone, state === 'origem' ? 'lembrete_embarque' : 'lembrete_destino');
    if (!justSaid(phone, b)) say(phone, { location_request: b });
    return;
  }
  if (state.endsWith('_opcoes')) { nudge(phone, body || T(phone, 'lembrete_opcoes')); return; }
  if (body) nudge(phone, body);
}

function askOrigin(phone: string): void {
  say(phone, { location_request: T(phone, 'pedir_embarque') });
  setSession(phone, 'origem');
}

function askDest(phone: string, data: any, userId?: string): void {
  say(phone, { location_request: T(phone, 'pedir_destino') });
  if (userId) {
    const recent = db.prepare(`SELECT dest_text text, dest_lat lat, dest_lng lng, MAX(requested_at) at FROM rides
      WHERE passenger_id = ? AND status = 'completed' GROUP BY dest_text ORDER BY at DESC LIMIT 3`).all(userId) as any[];
    if (recent.length) {
      data.recent = recent.map(r => ({ text: r.text, lat: r.lat, lng: r.lng }));
      say(phone, { buttons: { body: T(phone, 'destinos_recentes'),
        buttons: data.recent.map((r: any, i: number) => ({ id: `recent:${i}`, title: r.text.split(',')[0] })) } });
    }
  }
  setSession(phone, 'destino', data);
}

/** Localização enviada ou endereço digitado. */
async function pickPlace(m: Inbound, sess: any, which: 'origem' | 'destino'): Promise<void> {
  const data = sess.data || {};
  if (which === 'destino' && m.buttonId?.startsWith('recent:')) {
    const r = data.recent?.[Number(m.buttonId.slice(7))];
    if (r) { await setPlace(m.phone, data, which, r); return; }
  }
  if (m.type === 'location' && Number.isFinite(m.lat) && Number.isFinite(m.lng)) {
    const { reverseGeocode } = await import('../geo.ts');
    let label = [m.address].filter(Boolean).join(' ');
    if (!label) { try { label = (await reverseGeocode(m.lat!, m.lng!)).text; } catch { /* sem nome */ } }
    await setPlace(m.phone, data, which, { lat: m.lat!, lng: m.lng!, text: label || `Ponto no mapa (${m.lat!.toFixed(5)}, ${m.lng!.toFixed(5)})` });
    return;
  }
  const q = (m.text || '').trim();
  if (q.length < 3) {
    // áudio, foto, figurinha…: explica uma vez; texto curto ("1", "?"): lembra o passo — sem repetir em seguida
    if (m.type === 'other') nudge(m.phone, T(m.phone, 'midia_nao_entendo'));
    else repeatStep(m.phone, which);
    stuck(m.phone);
    return;
  }
  const { searchAddress } = await import('../geo.ts');
  const { cleanQuery, matchCities, fallbackQueries } = await import('./smart-search.ts');
  const near = which === 'destino' ? data.origem : null;          // destino: procura perto do embarque
  const ok = (list: any[]) => list.filter(x => x.in_coverage !== false);
  const cq = cleanQuery(q);                                      // "quero ir pra cidade de X" → "X"
  // cidade do Paraná citada pelo nome, mesmo escrito errado (Tupanci → Tupãssi)
  const cities = matchCities(q);
  let found = ok(await searchAddress(cq, undefined, false, near));
  // "rua tal em Tupanci": procura a rua dentro da cidade reconhecida
  const city = cities[0];
  if (city && !city.whole && city.rest.replace(/\b(rua|av|avenida)\b/g, '').trim().length >= 3) {
    const inCity = ok(await searchAddress(`${city.rest}, ${city.name}`, undefined, false, { lat: city.lat, lng: city.lng }));
    found = [...inCity, ...found.filter(f => !inCity.some(x => x.text === f.text))];
  }
  // nada? tenta de outros jeitos (sem número, sem "rua", só o fim)
  if (!found.length) {
    for (const alt of fallbackQueries(q)) {
      found = ok(await searchAddress(alt, undefined, false, near));
      if (found.length) break;
    }
  }
  const cityRows = cities.map(c => ({ city: true, text: `${c.name} - PR (centro)`, secondary: 'Cidade', lat: c.lat, lng: c.lng,
    whole: c.whole }));
  // o texto é só a cidade: ela vem primeiro; senão os endereços achados vêm primeiro
  const options = [...(city?.whole ? cityRows : []), ...found.slice(0, 8), ...(city?.whole ? [] : cityRows)].slice(0, 10);
  if (!options.length) {
    text(m.phone, T(m.phone, 'nao_achei', { busca: q.slice(0, 80) }));
    stuck(m.phone);
    return;
  }
  data[`${which}_opcoes`] = options.map((x: any) => ({ text: x.text, secondary: x.secondary, lat: x.lat, lng: x.lng,
    place_id: x.place_id, needs_details: x.needs_details, city: !!x.city }));
  say(m.phone, { list: {
    body: city?.whole
      ? T(m.phone, 'cidade_sugerida', { cidade: city.name })
      : T(m.phone, which === 'origem' ? 'lista_embarque' : 'lista_destino'),
    button: 'Escolher',
    rows: options.map((x: any, i: number) => x.city
      ? { id: `opt:${i}`, title: `📍 ${x.text.replace(' - PR (centro)', '')}`, description: 'Centro da cidade' }
      : { id: `opt:${i}`, title: x.text.split(',')[0], description: [x.text.split(',').slice(1).join(',').trim(), x.secondary].filter(Boolean).join(' · ') }),
  } });
  setSession(m.phone, `${which}_opcoes`, data);
}

async function choosePlace(m: Inbound, sess: any, which: 'origem' | 'destino'): Promise<void> {
  const data = sess.data || {};
  if (!m.buttonId?.startsWith('opt:')) {        // digitou de novo ou mandou localização
    setSession(m.phone, which, data);
    await pickPlace(m, { data }, which);
    return;
  }
  let p = data[`${which}_opcoes`]?.[Number(m.buttonId.slice(4))];
  if (!p) { text(m.phone, 'Opção inválida. Digite o endereço de novo.'); return; }
  if (p.needs_details && p.place_id) {
    const { resolvePlace } = await import('../geo.ts');
    p = await resolvePlace(p.place_id, undefined, p.text);
  }
  await setPlace(m.phone, data, which, { lat: p.lat, lng: p.lng, text: p.text });
}

async function setPlace(phone: string, data: any, which: 'origem' | 'destino', p: { lat: number; lng: number; text: string }): Promise<void> {
  const { assertInCoverage } = await import('../geo.ts');
  assertInCoverage(p, which === 'origem' ? 'embarque' : 'destino');
  data[which] = { lat: p.lat, lng: p.lng, text: String(p.text).slice(0, 300) };
  delete data[`${which}_opcoes`];
  if (which === 'origem') {
    const c = db.prepare('SELECT user_id FROM wa_contacts WHERE phone = ?').get(phone) as any;
    text(phone, T(phone, 'embarque_ok', { endereco: data.origem.text }));
    askDest(phone, data, c?.user_id);
    return;
  }
  text(phone, T(phone, 'destino_ok', { endereco: data.destino.text }));
  await offerQuotes(phone, data);
}

async function offerQuotes(phone: string, data: any): Promise<void> {
  const c = db.prepare('SELECT * FROM wa_contacts WHERE phone = ?').get(phone) as any;
  const user = passengerOf(c);
  const { quotes, rt } = await createQuotes(user.id, data.origem, data.destino);
  data.quotes = quotes.map((q: any) => ({ id: q.id, label: q.label, price_cents: q.price_cents }));
  const drivers = eligibleDrivers(data.origem.lat, data.origem.lng).length;
  const km = (rt.distance_m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  say(phone, { buttons: {
    body: T(phone, 'precos', {
      distancia: `${km} km`,
      precos: quotes.map((q: any) => `• ${q.label}: *${brl(q.price_cents)}*`).join('\n'),
      motoristas: drivers ? T(phone, 'motoristas_online', { quantidade: drivers }) : T(phone, 'motoristas_offline'),
    }),
    buttons: [...quotes.slice(0, 2).map((q: any) => ({ id: `cat:${q.id}`, title: `${q.label} ${brl(q.price_cents)}` })),
      { id: 'cancelar', title: 'Cancelar' }],
  } });
  setSession(phone, 'categoria', data);
}

async function chooseCategory(m: Inbound, sess: any, user: SessionUser): Promise<void> {
  const data = sess.data || {};
  if (m.buttonId === 'cancelar') { text(m.phone, T(m.phone, 'pedido_cancelado')); setSession(m.phone, 'inicio'); return; }
  const q = m.buttonId?.startsWith('cat:') ? data.quotes?.find((x: any) => x.id === m.buttonId!.slice(4)) : null;
  if (!q) { nudge(m.phone, 'Toque em uma das opções de corrida acima. 👆'); stuck(m.phone); return; }
  data.quote_id = q.id;
  const methods = availableMethods().filter(x => x.enabled && x.method !== 'cartao');
  if (!methods.length) { text(m.phone, T(m.phone, 'sem_pagamento')); offerHuman(m.phone); return; }
  say(m.phone, { buttons: {
    body: T(m.phone, 'forma_pagamento', { categoria: q.label, preco: brl(q.price_cents) }),
    buttons: methods.map(x => ({ id: `pay:${x.method}`, title: x.method === 'pix' ? 'Pix' : 'Dinheiro' })),
  } });
  setSession(m.phone, 'pagamento', data);
}

async function choosePayment(m: Inbound, sess: any, user: SessionUser): Promise<void> {
  const data = sess.data || {};
  const method = m.buttonId?.startsWith('pay:') ? m.buttonId.slice(4) : null;
  if (!method || !['pix', 'dinheiro'].includes(method)) { nudge(m.phone, 'Toque em *Pix* ou *Dinheiro* acima. 👆'); stuck(m.phone); return; }
  let rideId: string;
  try {
    rideId = (await createRideFromQuote(user, data.quote_id, method)).rideId;
  } catch (e: any) {
    if (e?.code === 'tarifa_mudou' || e?.status === 410) {
      text(m.phone, T(m.phone, 'preco_mudou'));
      await offerQuotes(m.phone, data);
      return;
    }
    throw e;
  }
  setSession(m.phone, 'corrida', { rideId });
  if (method === 'pix') {
    const p = getPaymentByRide(rideId);
    const r = getRide(rideId);
    if (r.status === 'pending_payment' && p) {
      if (p.pix_qr_base64) say(m.phone, { image: { png_base64: p.pix_qr_base64, caption: `Pix da corrida: ${brl(p.amount_cents)}` } });
      text(m.phone, T(m.phone, 'pix_pagar', { valor: brl(p.amount_cents) }));
      if (p.pix_qr_code) text(m.phone, p.pix_qr_code);
      text(m.phone, T(m.phone, 'pix_aguardando'));
    }
  }
}

// ---------------------------------------------------------------
// Durante a corrida
// ---------------------------------------------------------------

async function duringRide(m: Inbound, t: string, user: SessionUser, ride: any, sess: any): Promise<void> {
  if (t === 'cancelar' || m.buttonId === 'cancelar_corrida') {
    try {
      await cancelRide(ride, user, 'Cancelada pelo passageiro (WhatsApp)');
      text(m.phone, T(m.phone, 'cancelada_pelo_cliente'));
      setSession(m.phone, 'inicio');
    } catch (e: any) { text(m.phone, `⚠️ ${e?.message || 'Não foi possível cancelar.'} Se precisar, escreva *atendente*.`); offerHuman(m.phone); }
    return;
  }
  if (m.buttonId === 'cheguei_bem') {
    if (ride.status === 'awaiting_confirmation') await finalizeRide(ride.id, 'passenger');
    return;
  }
  if (m.buttonId === 'problema') {
    if (ride.status === 'awaiting_confirmation') {
      db.prepare(`UPDATE rides SET status = 'disputed' WHERE id = ? AND status = 'awaiting_confirmation'`).run(ride.id);
      rideEvent(ride.id, 'disputed', user.id, 'problema informado pelo WhatsApp', 'awaiting_confirmation', 'disputed');
      db.prepare(`INSERT INTO ride_issues (id, ride_id, user_id, role, kind, description, created_at) VALUES (?,?,?,?,?,?,?)`)
        .run(id('iss'), ride.id, user.id, 'passenger', 'whatsapp', 'Problema informado pelo WhatsApp', now());
    }
    handoff(m.phone, null, `informou um problema na corrida ${ride.id}`);
    return;
  }
  // texto livre com mototaxista designado: vai para o chat da corrida
  if (ride.driver_id && ['accepted', 'in_progress'].includes(ride.status) && m.type === 'text' && t) {
    db.prepare('INSERT INTO ride_messages (id, ride_id, sender_id, body, at) VALUES (?,?,?,?,?)')
      .run(id('msg'), ride.id, user.id, String(m.text).slice(0, 500), now());
    sseSend(ride.driver_id, 'ride_message', { ride_id: ride.id, sender_name: user.name, body: m.text, at: now() });
    notify(ride.driver_id, 'chat', `💬 ${user.name.split(' ')[0]}`, { body: String(m.text).slice(0, 500), rideId: ride.id, push: true });
    return;
  }
  const S: Record<string, string> = {
    pending_payment: 'Aguardando o pagamento do Pix.', requested: 'Procurando mototaxista…',
    accepted: 'O mototaxista está a caminho.', in_progress: 'Corrida em andamento.',
    awaiting_confirmation: 'O mototaxista informou que chegou ao destino.', disputed: 'Em análise pela central.',
  };
  say(m.phone, { buttons: { body: T(m.phone, 'situacao_corrida', { situacao: S[ride.status] || ride.status }),
    buttons: ['pending_payment', 'requested', 'accepted'].includes(ride.status) ? [{ id: 'cancelar_corrida', title: 'Cancelar corrida' }] : [{ id: 'atendente', title: 'Atendente' }] } });
}

function rate(phone: string, user: SessionUser, rideId: string, stars: number): void {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5 || !rideId) return;
  const r = db.prepare('SELECT * FROM rides WHERE id = ? AND passenger_id = ?').get(rideId, user.id) as any;
  if (r && r.status === 'completed' && r.driver_id && !db.prepare('SELECT 1 FROM ratings WHERE ride_id = ?').get(rideId)) {
    db.exec('BEGIN');
    try {
      db.prepare(`INSERT INTO ratings (id, ride_id, passenger_id, driver_id, stars, created_at) VALUES (?,?,?,?,?,?)`)
        .run(id('rat'), rideId, user.id, r.driver_id, stars, now());
      db.prepare('UPDATE drivers SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE user_id = ?').run(stars, r.driver_id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    notify(r.driver_id, 'rating', `Você recebeu ${stars} estrela(s) ⭐`, { rideId });
  }
  text(phone, T(phone, 'avaliacao_obrigado'));
  setSession(phone, 'inicio');
}

/** A central assume a conversa (o robô fica quieto até ela encerrar). */
function handoff(phone: string, c: any, why: string): void {
  const sess = getSession(phone);
  setSession(phone, sess.state, sess.data, 1);
  text(phone, T(phone, 'atendente'));
  offerHuman(phone);
  const name = c?.name || (db.prepare('SELECT name FROM wa_contacts WHERE phone = ?').get(phone) as any)?.name || 'Cliente';
  notifyAdmins('support', '💬 WhatsApp: cliente aguardando atendente', { body: `${name} ${why}.`, url: '/admin#whatsapp' });
}

// ---------------------------------------------------------------
// Avisos da corrida → WhatsApp do passageiro
// ---------------------------------------------------------------

function rideInfo(r: any): { driver: any; moto: string } {
  const d = r.driver_id ? db.prepare(`SELECT u.name, d.moto_brand, d.moto_model, d.moto_color, d.moto_plate, d.last_lat, d.last_lng,
    d.rating_sum, d.rating_count FROM users u JOIN drivers d ON d.user_id = u.id WHERE u.id = ?`).get(r.driver_id) as any : null;
  return { driver: d, moto: d ? [d.moto_brand, d.moto_model, d.moto_color].filter(Boolean).join(' ') : '' };
}

function onRideNotice(userId: string, kind: string, title: string, opts: any): void {
  const c = db.prepare('SELECT phone FROM wa_contacts WHERE user_id = ?').get(userId) as any;
  if (!c || !opts?.rideId) return;
  const phone = c.phone;
  const r = db.prepare('SELECT * FROM rides WHERE id = ?').get(opts.rideId) as any;
  if (!r) return;
  switch (kind) {
    case 'ride_requested':
      text(phone, (/pagamento confirmado/i.test(title) ? T(phone, 'pix_recebido') + '\n\n' : '') + T(phone, 'procurando'));
      break;
    case 'ride_accepted': {
      const { driver, moto } = rideInfo(r);
      const code = ensureBoardingCode(r);
      const eta = driver?.last_lat != null
        ? Math.max(1, Math.round(haversineM(driver.last_lat, driver.last_lng, r.origin_lat, r.origin_lng) * 1.3 / (25000 / 60))) : null;
      const rating = driver?.rating_count ? ` · ⭐ ${(driver.rating_sum / driver.rating_count).toFixed(1)}` : '';
      text(phone, T(phone, 'motorista_aceitou', {
        motorista: String(driver?.name || 'Seu mototaxista').split(' ')[0], avaliacao: rating.replace(/^ · /, ''),
        moto: moto || '—', placa: driver?.moto_plate || '—', codigo: code,
        tempo: eta ? T(phone, 'tempo_chegada', { minutos: eta }) : '',
        pagamento: r.payment_method === 'dinheiro' ? T(phone, 'pagamento_dinheiro', { valor: brl(chargeOf(r)) }) : T(phone, 'pagamento_pix'),
      }));
      break;
    }
    case 'driver_approaching': case 'driver_arrived': case 'driver_waiting': case 'ride_redispatch':
    case 'refund': case 'payment_failed': case 'boarding_code_wrong':
      text(phone, `*${title}*${opts.body ? '\n' + opts.body : ''}`);
      break;
    case 'ride_started':
      text(phone, T(phone, 'embarque_confirmado'));
      break;
    case 'confirm_required':
      say(phone, { buttons: { body: T(phone, 'confirmar_chegada'),
        buttons: [{ id: 'cheguei_bem', title: 'Cheguei bem ✅' }, { id: 'problema', title: 'Tive um problema' }] } });
      break;
    case 'ride_completed':
      say(phone, { list: { body: T(phone, 'corrida_concluida'), button: 'Avaliar',
        rows: [5, 4, 3, 2, 1].map(n => ({ id: `nota:${n}`, title: '⭐'.repeat(n), description: ['', 'Ruim', 'Regular', 'Boa', 'Muito boa', 'Excelente'][n] })) } });
      setSession(phone, 'avaliacao', { rideId: r.id });
      break;
    case 'ride_cancelled':
      text(phone, T(phone, 'corrida_cancelada', { motivo: opts.body || '' }));
      setSession(phone, 'inicio');
      break;
    case 'chat':
      text(phone, `${title}: ${opts.body || ''}`);
      break;
    default:
  }
}

// ---------------------------------------------------------------
// Chamar mototaxistas pelo WhatsApp
// ---------------------------------------------------------------

/** Conversa do WhatsApp deste telefone do cadastro (com ou sem o 9). */
export function waContactOf(cadPhone: string): { phone: string; last_in_at: number | null } | null {
  const key = phoneKey(cadPhone);
  if (!key) return null;
  const rows = db.prepare(`SELECT phone, last_in_at FROM wa_contacts WHERE phone NOT LIKE 'sim%' AND phone LIKE ?`)
    .all('%' + key.slice(-8)) as any[];
  return rows.filter(c => phoneKey(c.phone) === key).sort((a, b) => (b.last_in_at || 0) - (a.last_in_at || 0))[0] ?? null;
}

/**
 * Diagnóstico de cada mototaxista aprovado: recebe ou não a chamada pelo
 * WhatsApp numa corrida na cidade-sede agora, e por quê.
 */
export function driverDiagnostics(t = now()): any[] {
  const radiusKm = Math.max(1, Number(waSetting('wa_driver_radius_km')) || 30);
  const cLat = getSettingNum('center_lat'), cLng = getSettingNum('center_lng');
  const debtLimit = getSettingNum('driver_debt_limit_cents');
  const tpl = waSetting('wa_driver_template');
  const rows = db.prepare(`SELECT d.user_id, u.name, u.phone, u.blocked, d.online, d.last_lat, d.last_lng, d.last_loc_at
    FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.status = 'approved' ORDER BY u.name`).all() as any[];
  return rows.map(d => {
    const problems: string[] = [], notes: string[] = [];
    const wa = toWaPhone(d.phone || '');
    if (!wa) problems.push('telefone do cadastro inválido ou vazio');
    if (d.blocked) problems.push('conta bloqueada');
    const debt = driverBalance(d.user_id).debt_cents;
    if (debt > debtLimit) problems.push(`dívida de comissão acima do limite (${brl(debt)})`);
    if (!driverFree(d.user_id)) notes.push('em corrida agora');
    const distKm = d.last_lat != null ? haversineM(d.last_lat, d.last_lng, cLat, cLng) / 1000 : null;
    if (distKm == null) notes.push('nunca ficou online no app (conta como cidade-sede)');
    else if (distKm > radiusKm) problems.push(`está longe: última posição a ${distKm.toFixed(0)} km da cidade-sede`);
    const c = wa ? waContactOf(d.phone) : null;
    const hours = c?.last_in_at ? (t - c.last_in_at) / 3600_000 : null;
    const windowOpen = hours != null && hours < 24;
    let via: string;
    if (windowOpen) via = `mensagem com botão (falou com a VAIRO há ${hours! < 1 ? 'menos de 1 h' : Math.floor(hours!) + ' h'})`;
    else {
      via = tpl ? `só pelo modelo "${tpl}" (não falou com a VAIRO nas últimas 24 h)` : 'nenhum (sem modelo e sem conversa nas últimas 24 h)';
      if (!tpl) problems.push('sem modelo configurado e não falou com a VAIRO nas últimas 24 h');
    }
    const lastCall = db.prepare(`SELECT status, error, sent_at, via FROM wa_driver_offers WHERE driver_id = ? AND phone NOT LIKE 'sim%'
      ORDER BY sent_at DESC LIMIT 1`).get(d.user_id) as any;
    return {
      driver_id: d.user_id, name: d.name, phone: d.phone, wa_phone: c?.phone || wa, online: !!d.online,
      dist_km: distKm != null ? Math.round(distKm * 10) / 10 : null, window_open: windowOpen, via,
      status: problems.length ? 'nao_recebe' : windowOpen ? 'recebe' : 'so_modelo', problems, notes,
      last_call: lastCall ?? null,
    };
  });
}

/** Chamada de TESTE para um mototaxista: mostra na hora a resposta da Meta. */
export async function testDriverCall(driverId: string): Promise<{ ok: boolean; via: string; phone: string; error?: string }> {
  const d = db.prepare(`SELECT u.name, u.phone FROM users u JOIN drivers dr ON dr.user_id = u.id WHERE u.id = ?`).get(driverId) as any;
  if (!d) throw new ApiError(404, 'Mototaxista não encontrado.');
  const wa = toWaPhone(d.phone || '');
  if (!wa) throw new ApiError(400, 'Telefone do cadastro inválido.');
  const c = waContactOf(d.phone);
  const phone = c?.phone || wa;
  const open = !!(c?.last_in_at && c.last_in_at > now() - 24 * 3600_000);
  const tpl = waSetting('wa_driver_template');
  if (!open && !tpl) return { ok: false, via: 'modelo', phone, error: 'Sem modelo configurado e o mototaxista não falou com a VAIRO nas últimas 24 h.' };
  const msg: OutMsg = open
    ? { buttons: { body: `🧪 *Teste da VAIRO*\nOlá, ${String(d.name).split(' ')[0]}! É assim que as chamadas de corrida chegam. Toque no botão para confirmar.`,
      buttons: [{ id: 'ACEITAR:TESTE', title: 'Aceitar corrida' }] } }
    : { template: { name: tpl, lang: waSetting('wa_template_lang'),
      params: [String(d.name).split(' ')[0], 'TESTE — Praça da Matriz', 'TESTE — Rodoviária', '🧪 Chamada de teste (não é corrida)', 'R$ 0,00'],
      buttons: ['ACEITAR:TESTE'] } };
  const res = await waSendResult(phone, msg);
  return { ok: res.ok, via: open ? 'botao' : 'modelo', phone, error: res.error };
}

/** O mototaxista está livre para outra corrida? */
function driverFree(userId: string): boolean {
  return !db.prepare(`SELECT 1 FROM rides WHERE driver_id = ? AND status IN (${BUSY_STATES.map(() => '?').join(',')}) LIMIT 1`)
    .get(userId, ...BUSY_STATES);
}

/**
 * Corridas sem aceite: depois de `wa_driver_fallback_s` (ou na hora, se não
 * há ninguém online no app) chama pelo WhatsApp os mototaxistas aprovados,
 * livres e sem dívida acima do limite, mais perto primeiro. Uma vez por
 * corrida e por mototaxista.
 */
export function runDriverFallback(t = now()): number {
  const mode = waSetting('wa_driver_mode');
  if (mode === 'desligado') return 0;
  const waitMs = Math.max(0, Number(waSetting('wa_driver_fallback_s')) || 0) * 1000;
  const max = Math.max(1, Number(waSetting('wa_driver_max')) || 10);
  const rides = db.prepare(`SELECT * FROM rides r WHERE r.status = 'requested' AND r.driver_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM wa_driver_offers o WHERE o.ride_id = r.id)`).all() as any[];
  let sent = 0;
  for (const r of rides) {
    if (mode === 'whatsapp' && !db.prepare('SELECT 1 FROM wa_contacts WHERE user_id = ?').get(r.passenger_id)) continue;
    const online = eligibleDrivers(r.origin_lat, r.origin_lng).length;
    if (online > 0 && t - r.requested_at < waitMs) continue;
    const debtLimit = getSettingNum('driver_debt_limit_cents');
    // só quem está perto do embarque (última posição conhecida, online ou não):
    // quem está em outra cidade/estado não recebe a chamada
    const radiusM = Math.max(1, Number(waSetting('wa_driver_radius_km')) || 30) * 1000;
    // quem nunca ficou online no app não tem posição: conta como estando na cidade-sede
    const cLat = getSettingNum('center_lat'), cLng = getSettingNum('center_lng');
    const drivers = (db.prepare(`SELECT d.user_id, u.phone, u.name, d.last_lat, d.last_lng FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'approved' AND u.blocked = 0 AND u.phone IS NOT NULL AND u.phone <> ''`).all() as any[])
      .filter(d => toWaPhone(d.phone) && driverFree(d.user_id) && driverBalance(d.user_id).debt_cents <= debtLimit)
      .map(d => ({ ...d, dist: haversineM(d.last_lat ?? cLat, d.last_lng ?? cLng, r.origin_lat, r.origin_lng) }))
      .filter(d => d.dist <= radiusM)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, max);
    const pax = db.prepare('SELECT name FROM users WHERE id = ?').get(r.passenger_id) as any;
    // corrida do simulador: as chamadas aos mototaxistas também ficam no simulador
    const simRide = !!db.prepare(`SELECT 1 FROM wa_contacts WHERE user_id = ? AND phone LIKE 'sim%'`).get(r.passenger_id);
    if (!simRide && !waEnabled()) continue;    // atendimento desligado: não chama ninguém de verdade
    const split = splitCommission(r.price_cents, r.commission_pct);
    const pay = r.payment_method !== 'dinheiro' ? '✅ JÁ PAGO no Pix'
      : chargeOf(r) === 0 ? '🎟️ GRÁTIS por cupom (não cobrar; a VAIRO paga você)'
      : `💵 Receber ${brl(chargeOf(r))} em DINHEIRO${r.discount_cents ? ' (cliente com cupom; você recebe igual)' : ''}`;
    const maps = `https://maps.google.com/?q=${r.origin_lat},${r.origin_lng}`;
    for (const d of drivers) {
      // o número que o WhatsApp usa pode vir sem o 9 (ou com): casa pelo DDD + 8 últimos dígitos
      const contact = simRide ? null : waContactOf(d.phone);
      const phone = simRide ? 'sim' + toWaPhone(d.phone)! : (contact?.phone || toWaPhone(d.phone)!);
      // janela de 24 h aberta (o mototaxista mandou mensagem para a VAIRO): mensagem com botão;
      // fechada: só por modelo aprovado na Meta (regra do WhatsApp)
      const windowOpen = simRide
        ? !!db.prepare('SELECT 1 FROM wa_contacts WHERE phone = ? AND last_in_at > ?').get(phone, t - 24 * 3600_000)
        : !!(contact && contact.last_in_at > t - 24 * 3600_000);
      const via = windowOpen || isSim(phone) ? 'botao' : 'modelo';
      try {
        db.prepare(`INSERT INTO wa_driver_offers (ride_id, driver_id, phone, sent_at, via, dist_m) VALUES (?,?,?,?,?,?)`)
          .run(r.id, d.user_id, phone, t, via, Math.round(d.dist));
      } catch { continue; }                     // já chamado
      const name = String(pax?.name || 'Cliente').split(' ')[0];
      const tpl = waSetting('wa_driver_template');
      const markFail = (why: string) => db.prepare(`UPDATE wa_driver_offers SET status = 'falhou', error = ? WHERE ride_id = ? AND driver_id = ?`)
        .run(why.slice(0, 300), r.id, d.user_id);
      if (via === 'modelo' && !tpl) { markFail('Sem modelo configurado e o mototaxista não falou com a VAIRO nas últimas 24 h.'); continue; }
      const msg: OutMsg = via === 'botao'
        ? { buttons: {
          body: waText('mot_chamada', { cliente: name, embarque: r.origin_text, mapa: maps, destino: r.dest_text, pagamento: pay, valor: brl(split.driver_cents) }),
          buttons: [{ id: `ACEITAR:${r.id}`, title: 'Aceitar corrida' }],
        } }
        : { template: { name: tpl, lang: waSetting('wa_template_lang'),
          params: [name, r.origin_text, r.dest_text, pay, brl(split.driver_cents)], buttons: [`ACEITAR:${r.id}`] } };
      void waSendResult(phone, msg).then(res => { if (!res.ok) markFail(res.error || 'recusado pela Meta'); });
      sent++;
    }
    if (drivers.length) rideEvent(r.id, 'whatsapp_drivers', undefined, `${drivers.length} mototaxista(s) chamados pelo WhatsApp`);
  }
  return sent;
}

/** Mototaxista aprovado com este telefone no cadastro. */
function driverByPhone(phone: string): any {
  const key = phoneKey(phone);
  return key ? (db.prepare(`SELECT u.id, u.name, u.phone FROM users u JOIN drivers d ON d.user_id = u.id
    WHERE u.role = 'driver' AND d.status = 'approved'`).all() as any[]).find(u => phoneKey(u.phone) === key) ?? null : null;
}

/** [Aceitar] tocado no WhatsApp: mesmo aceite atômico do app. */
async function driverAccept(phone: string, rideId: string): Promise<void> {
  const key = phoneKey(phone);
  const drv = key ? (db.prepare(`SELECT u.id, u.name, u.phone FROM users u JOIN drivers d ON d.user_id = u.id
    WHERE u.role = 'driver'`).all() as any[]).find(u => phoneKey(u.phone) === key) : null;
  if (!drv) { text(phone, waText('mot_fora_cadastro')); return; }
  try {
    await acceptRide({ id: drv.id, name: drv.name }, rideId, { viaWhatsapp: true });
  } catch (e: any) {
    db.prepare(`UPDATE wa_driver_offers SET status = 'tarde' WHERE ride_id = ? AND driver_id = ?`).run(rideId, drv.id);
    text(phone, /já foi aceita/i.test(e?.message || '') ? waText('mot_tarde')
      : `⚠️ ${e?.message || 'Não foi possível aceitar.'}`);
    return;
  }
  db.prepare(`UPDATE wa_driver_offers SET status = 'aceita' WHERE ride_id = ? AND driver_id = ?`).run(rideId, drv.id);
  const r = getRide(rideId);
  const pax = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(r.passenger_id) as any;
  const base = (process.env.PUBLIC_URL || 'https://assis-mototaxi.fly.dev').replace(/\/$/, '');
  text(phone, waText('mot_aceita', {
    cliente: String(pax?.name || 'Cliente').split(' ')[0], embarque: r.origin_text, destino: r.dest_text,
    pagamento: r.payment_method !== 'dinheiro' ? '✅ Já pago no Pix'
      : chargeOf(r) === 0 ? '🎟️ Grátis por cupom: não cobre nada (a VAIRO paga você)'
      : `💵 Receber ${brl(chargeOf(r))} em dinheiro${r.discount_cents ? ' (cliente com cupom; você recebe igual)' : ''}`,
    link: `${base}/motorista`,
  }));
  say(phone, { location: { lat: r.origin_lat, lng: r.origin_lng, name: 'Embarque do cliente', address: r.origin_text } });
}

/**
 * Pix das corridas do WhatsApp: o passageiro não tem o app aberto para
 * conferir o pagamento, então a VAIRO pergunta ao Mercado Pago (além do
 * aviso automático do webhook). Pagou: libera a corrida para os mototaxistas.
 */
export async function syncWhatsappPix(): Promise<number> {
  const rows = db.prepare(`SELECT r.id FROM rides r JOIN wa_contacts c ON c.user_id = r.passenger_id
    WHERE r.status = 'pending_payment'`).all() as any[];
  let released = 0;
  for (const { id: rid } of rows) {
    try {
      const p = getPaymentByRide(rid);
      if (!p || p.test_mode || !['criado', 'aguardando_pagamento'].includes(p.status)) continue;
      const fresh = await syncPayment(p);
      if (isReleasable(fresh) && releaseRideForDispatch(rid) >= 0) released++;
    } catch (e: any) { console.error(`[whatsapp] Pix da corrida ${rid}:`, e?.message || e); }
  }
  return released;
}

// ---------------------------------------------------------------
// Ligação com o app
// ---------------------------------------------------------------

let _started = false;
export function startWhatsapp(): void {
  if (_started) return;
  _started = true;
  onNotify(onRideNotice);
  const timer = setInterval(() => {
    try { runDriverFallback(); } catch (e: any) { console.error('[whatsapp] chamada de mototaxistas:', e?.message || e); }
    try { remindStalled(); } catch (e: any) { console.error('[whatsapp] lembrete de pedido parado:', e?.message || e); }
    syncWhatsappPix().catch(() => { });
  }, 10_000);
  timer.unref();
}
