/**
 * Corridas pelo WhatsApp (API oficial da Meta): webhook (verificação e
 * assinatura), conversa completa pelo simulador da central, Pix e dinheiro,
 * chamada dos mototaxistas pelo WhatsApp, aceite atômico, atendimento humano
 * e acesso restrito à central. Nada sai para a Meta (números "sim…").
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-wa@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-wa-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-whatsapp';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-wa-'));

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const bot = await import('../server/whatsapp/bot.ts');
const pay = await import('../server/payments.ts');
const rides = await import('../server/rides.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

let base = '';
let close: () => Promise<void>;

function actor() {
  let cookie = '';
  return {
    async req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
      const r = await fetch(base + p, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const m = /^amt_session=([^;]*)/.exec(c);
        if (m) cookie = m[1] ? `amt_session=${m[1]}` : '';
      }
      const ct = r.headers.get('content-type') || '';
      let data: any = {};
      if (ct.includes('json')) { try { data = await r.json(); } catch { } } else { data = await r.text(); }
      return { status: r.status, data };
    },
  };
}
const fakeDoc = () => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;
const uid = (email: string) => (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as any).id as string;

const adm = actor(), drvA = actor(), drvB = actor(), pax = actor();
let drvAId = '', drvBId = '';

async function registerDriver(a: ReturnType<typeof actor>, email: string, cpf: string, plate: string, phone: string, online: boolean) {
  await a.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: `${email[0].toUpperCase()}${email.split('@')[0].slice(1)} Moto`, cpf, phone, email, password: 'senha12345',
  });
  await a.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', decl_cat_a_ear: true, address: 'Rua A, 10', moto_plate: plate,
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Preta',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  const id = uid(email);
  assert.equal((await adm.req('POST', `/api/admin/drivers/${id}/review`, { action: 'approve' })).status, 200);
  await a.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 });
  if (online) await a.req('POST', '/api/driver/online', { online: true });
  return id;
}

const ORIG = { lat: -24.4156, lng: -53.5216 }, DEST = { lat: -24.4060, lng: -53.5150 };

/** Uma mensagem do "cliente" no simulador; devolve as mensagens do robô que vieram depois. */
async function sim(phone: string, msg: any) {
  const before = (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE phone = ?`).get('sim55' + phone) as any).c;
  const r = await adm.req('POST', '/api/admin/whatsapp/simulate', { phone, ...msg });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return (db.prepare(`SELECT * FROM wa_messages WHERE phone = ? ORDER BY at, rowid`).all('sim55' + phone) as any[])
    .slice(before).filter(m => m.direction === 'out').map(m => ({ ...m, payload: JSON.parse(m.payload || '{}') }));
}
const buttonsOf = (out: any[]) => out.flatMap(m => m.payload.buttons?.buttons || []);
const bodies = (out: any[]) => out.map(m => m.body).join('\n');
const contactUser = (phone: string) => (db.prepare('SELECT user_id FROM wa_contacts WHERE phone = ?').get('sim55' + phone) as any)?.user_id;

/** Conversa até a escolha da forma de pagamento. Devolve os botões de pagamento. */
async function orderUntilPayment(phone: string) {
  let out = await sim(phone, { text: 'oi', name: 'Maria Cliente' });
  assert.ok(!buttonsOf(out).some((b: any) => b.id.startsWith('termos')), 'sem botão de aceitar Termos');
  if (bodies(out).match(/Como você gostaria de ser chamado/)) {   // primeira corrida: pergunta o nome
    out = await sim(phone, { text: 'maria cliente' });
    assert.match(bodies(out), /Prazer, Maria!/);
  }
  assert.equal(out.at(-1).type, 'location_request');
  out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Embarque: \*?Praça Central/);
  out = await sim(phone, { ...DEST, address: 'Rodoviária' });
  assert.match(bodies(out), /Destino: \*?Rodoviária/);
  const cats = buttonsOf(out).filter((b: any) => b.id.startsWith('cat:'));
  assert.ok(cats.length >= 1, 'tem categoria');
  out = await sim(phone, { button_id: cats[0].id, button_title: cats[0].title });
  return buttonsOf(out).map((b: any) => b.id);
}

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'wa.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  await adm.req('POST', '/api/auth/login', { email: 'dono-wa@teste.com', password: 'senha-admin-wa-teste' });
  drvAId = await registerDriver(drvA, 'zeca@wa.test', '52998224725', 'AAA1A11', '(44) 98888-0001', true);
  drvBId = await registerDriver(drvB, 'tiao@wa.test', '11144477735', 'BBB2B22', '(44) 98888-0002', false);
  await pax.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Pax App', phone: '(44) 90000-7777', email: 'pax@wa.test', password: 'senha12345' });
});
after(async () => { await close(); });

test('webhook: verificação da Meta só com o token combinado', async () => {
  dbMod.setCredential('WA_VERIFY_TOKEN', 'combinado-123', uid('dono-wa@teste.com'));
  const ok = await adm.req('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=combinado-123&hub.challenge=987');
  assert.equal(ok.status, 200);
  assert.equal(ok.data, '987');
  const bad = await adm.req('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=987');
  assert.equal(bad.status, 403);
});

test('webhook: sem assinatura válida é recusado; com assinatura, ignora enquanto desligado', async () => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '5544911112222', id: 'wamid.X1', type: 'text', text: { body: 'oi' } }] } }] }] });
  assert.equal((await adm.req('POST', '/api/webhooks/whatsapp', body)).status, 401);   // sem segredo configurado
  dbMod.setCredential('WA_APP_SECRET', 'segredo-app', uid('dono-wa@teste.com'));
  assert.equal((await adm.req('POST', '/api/webhooks/whatsapp', body, { 'X-Hub-Signature-256': 'sha256=00' })).status, 401);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'segredo-app').update(body).digest('hex');
  assert.equal((await adm.req('POST', '/api/webhooks/whatsapp', body, { 'X-Hub-Signature-256': sig })).status, 200);
  await new Promise(r => setTimeout(r, 50));
  assert.equal((db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE phone = '5544911112222'`).get() as any).c, 0, 'desligado: não processa');
});

test('webhook: converte texto, localização, botões e status', () => {
  // importa a função pura via rotas
  return import('../server/whatsapp/routes.ts').then(({ parseWebhook }) => {
    const got = parseWebhook({ entry: [{ changes: [{ value: {
      contacts: [{ wa_id: '5544900000001', profile: { name: 'Joana' } }],
      messages: [
        { from: '5544900000001', id: 'a', type: 'text', text: { body: 'oi' } },
        { from: '5544900000001', id: 'b', type: 'location', location: { latitude: -24.4, longitude: -53.5, name: 'Casa' } },
        { from: '5544900000001', id: 'c', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'pay:pix', title: 'Pix' } } },
        { from: '5544900000001', id: 'd', type: 'button', button: { payload: 'ACEITAR:ride_1', text: 'Aceitar' } },
      ] } }] }] });
    assert.equal(got.length, 4);
    assert.equal(got[0].name, 'Joana');
    assert.equal(got[1].type, 'location');
    assert.equal(got[1].lat, -24.4);
    assert.equal(got[2].buttonId, 'pay:pix');
    assert.equal(got[3].buttonId, 'ACEITAR:ride_1');
  });
});

test('central: só administrador acessa o WhatsApp e o simulador', async () => {
  assert.equal((await pax.req('GET', '/api/admin/whatsapp')).status, 403);
  assert.equal((await pax.req('POST', '/api/admin/whatsapp/simulate', { phone: '44911110000', text: 'oi' })).status, 403);
  assert.equal((await drvA.req('GET', '/api/admin/whatsapp')).status, 403);
  const r = await adm.req('GET', '/api/admin/whatsapp');
  assert.equal(r.status, 200);
  assert.equal(r.data.credentials.WA_APP_SECRET.filled, true);
  assert.ok(!JSON.stringify(r.data).includes('segredo-app'), 'segredo não volta inteiro');
  assert.match(r.data.webhook_url, /\/api\/webhooks\/whatsapp$/);
  // ligar sem número e token: recusado
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_enabled: '1' } })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_driver_mode: 'qualquer' } })).status, 400);
});

test('pagamento pelo WhatsApp: só Pix e dinheiro (cartão desligado)', async () => {
  const ids = await orderUntilPayment('44911110001');
  assert.ok(ids.includes('pay:dinheiro'));
  assert.ok(!ids.some(i => i.includes('cartao')), 'cartão não aparece');
  await sim('44911110001', { text: 'cancelar' });
});

test('corrida em dinheiro: passa pelo app, mototaxista aceita no app e o cliente recebe tudo no WhatsApp', async () => {
  const phone = '44911110002';
  await orderUntilPayment(phone);
  const out = await sim(phone, { button_id: 'pay:dinheiro', button_title: 'Dinheiro' });
  const userId = contactUser(phone);
  const ride = db.prepare('SELECT * FROM rides WHERE passenger_id = ? ORDER BY requested_at DESC').get(userId) as any;
  assert.equal(ride.status, 'requested', 'corrida criada no app, procurando mototaxista');
  assert.equal(ride.payment_method, 'dinheiro');
  assert.match(bodies(out), /Procurando|procurando|mototaxista/i);

  // mototaxista online aceita pelo APP
  assert.equal((await drvA.req('POST', `/api/driver/rides/${ride.id}/accept`)).status, 200);
  await new Promise(r => setTimeout(r, 30));
  const msgs = db.prepare(`SELECT body FROM wa_messages WHERE phone = ? AND direction = 'out'`).all('sim55' + phone) as any[];
  const all = msgs.map(m => m.body).join('\n');
  const code = (db.prepare('SELECT boarding_code FROM rides WHERE id = ?').get(ride.id) as any).boarding_code;
  assert.match(all, /zeca/i, 'nome do mototaxista');
  assert.match(all, /AAA1A11/, 'placa');
  assert.ok(code && all.includes(code), 'código de embarque enviado ao cliente');

  // mensagem livre do cliente vai para o chat da corrida
  await sim(phone, { text: 'estou de camiseta azul' });
  assert.ok(db.prepare('SELECT 1 FROM ride_messages WHERE ride_id = ? AND body = ?').get(ride.id, 'estou de camiseta azul'));

  // chegada, embarque com código, fim
  assert.equal((await drvA.req('POST', `/api/driver/rides/${ride.id}/arrived`)).status, 200);
  assert.equal((await drvA.req('POST', `/api/driver/rides/${ride.id}/start`, { code })).status, 200);
  assert.equal((await drvA.req('POST', `/api/driver/rides/${ride.id}/complete`)).status, 200);
  let st = (db.prepare('SELECT status FROM rides WHERE id = ?').get(ride.id) as any).status;
  if (st === 'awaiting_confirmation') {
    const last = await sim(phone, { button_id: 'cheguei_bem', button_title: 'Cheguei bem' });
    void last;
    st = (db.prepare('SELECT status FROM rides WHERE id = ?').get(ride.id) as any).status;
  }
  assert.equal(st, 'completed');
  // avaliação
  const sess = db.prepare('SELECT state FROM wa_sessions WHERE phone = ?').get('sim55' + phone) as any;
  assert.equal(sess.state, 'avaliacao');
  await sim(phone, { button_id: 'nota:5', button_title: '5' });
  assert.ok(db.prepare('SELECT 1 FROM ratings WHERE ride_id = ? AND stars = 5').get(ride.id));
});

test('Pix: corrida só vai para os mototaxistas depois do pagamento', async () => {
  const phone = '44911110003';
  const ids = await orderUntilPayment(phone);
  if (!ids.includes('pay:pix')) return;      // Pix desligado neste ambiente
  const out = await sim(phone, { button_id: 'pay:pix', button_title: 'Pix' });
  const ride = db.prepare('SELECT * FROM rides WHERE passenger_id = ? ORDER BY requested_at DESC').get(contactUser(phone)) as any;
  assert.equal(ride.payment_method, 'pix');
  assert.equal(ride.status, 'pending_payment');
  assert.match(bodies(out), /Pague .* no Pix/);
  // provedor confirma (modo de teste)
  const p = pay.getPaymentByRide(ride.id)!;
  pay.applyPaymentStatus(p, 'pago');
  rides.releaseRideForDispatch(ride.id);
  await new Promise(r => setTimeout(r, 30));
  assert.equal((db.prepare('SELECT status FROM rides WHERE id = ?').get(ride.id) as any).status, 'requested');
  const msgs = (db.prepare(`SELECT body FROM wa_messages WHERE phone = ? AND direction = 'out'`).all('sim55' + phone) as any[]).map(m => m.body).join('\n');
  assert.match(msgs, /Pix recebido/i);
  await sim(phone, { text: 'cancelar' });
  assert.equal((db.prepare('SELECT status FROM rides WHERE id = ?').get(ride.id) as any).status, 'cancelled');
});

test('ninguém aceita no app: chama pelo WhatsApp do mototaxista, com nome, endereço e pagamento; só um leva', async () => {
  // A fica ocupado/offline: deixa só o B (offline no app) e o A também offline
  await drvA.req('POST', '/api/driver/online', { online: false });
  const phone = '44911110004';
  await orderUntilPayment(phone);
  await sim(phone, { button_id: 'pay:dinheiro', button_title: 'Dinheiro' });
  const ride = db.prepare('SELECT * FROM rides WHERE passenger_id = ? ORDER BY requested_at DESC').get(contactUser(phone)) as any;
  assert.equal(ride.status, 'requested');

  const sent = bot.runDriverFallback();          // ninguém online no app: chama na hora
  assert.equal(sent, 2);
  const offers = db.prepare('SELECT * FROM wa_driver_offers WHERE ride_id = ?').all(ride.id) as any[];
  assert.equal(offers.length, 2);
  assert.ok(offers.every(o => o.phone.startsWith('sim')), 'corrida do simulador: chamadas também simuladas');
  const call = db.prepare(`SELECT * FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at DESC`).get(offers.find(o => o.driver_id === drvBId)!.phone) as any;
  assert.match(call.body, /Maria/, 'nome da cliente');
  assert.match(call.body, /Praça Central/, 'endereço de embarque');
  assert.match(call.body, /maps\.google\.com/, 'localização');
  assert.match(call.body, /Rodoviária/, 'destino');
  assert.match(call.body, /DINHEIRO/, 'avisa que é para receber em dinheiro');
  assert.equal(bot.runDriverFallback(), 0, 'não chama de novo');

  // B aceita pelo WhatsApp; A toca depois e chega tarde
  const phoneB = offers.find(o => o.driver_id === drvBId)!.phone.slice(5);
  const phoneA = offers.find(o => o.driver_id === drvAId)!.phone.slice(5);
  const okB = await sim(phoneB, { button_id: `ACEITAR:${ride.id}`, button_title: 'Aceitar corrida' });
  assert.match(bodies(okB), /A corrida é sua/);
  const r2 = db.prepare('SELECT * FROM rides WHERE id = ?').get(ride.id) as any;
  assert.equal(r2.status, 'accepted');
  assert.equal(r2.driver_id, drvBId);
  const lateA = await sim(phoneA, { button_id: `ACEITAR:${ride.id}`, button_title: 'Aceitar corrida' });
  assert.match(bodies(lateA), /Outro mototaxista já pegou/);
  assert.equal((db.prepare('SELECT driver_id FROM rides WHERE id = ?').get(ride.id) as any).driver_id, drvBId);
  // cliente avisado
  const cli = (db.prepare(`SELECT body FROM wa_messages WHERE phone = ? AND direction = 'out'`).all('sim55' + phone) as any[]).map(m => m.body).join('\n');
  assert.match(cli, /tiao/i);
  await drvB.req('POST', `/api/driver/rides/${ride.id}/cancel`, { reason: 'teste' });
});

test('número que não é de mototaxista não aceita corrida', async () => {
  const out = await sim('44933330000', { button_id: 'ACEITAR:ride_qualquer', button_title: 'Aceitar corrida' });
  assert.match(bodies(out), /não está no cadastro/);
});

test('atendente: a central assume, responde e devolve ao robô', async () => {
  const phone = '44911110005';
  await sim(phone, { text: 'oi', name: 'Carla' });
  const out = await sim(phone, { text: 'atendente' });
  assert.match(bodies(out), /atendente da VAIRO/);
  assert.equal((db.prepare('SELECT human FROM wa_sessions WHERE phone = ?').get('sim55' + phone) as any).human, 1);
  // robô quieto
  assert.equal((await sim(phone, { text: 'alô?' })).length, 0);
  const send = await adm.req('POST', `/api/admin/whatsapp/conversations/sim55${phone}/send`, { text: 'Olá Carla, em que posso ajudar?' });
  assert.equal(send.status, 200);
  const conv = await adm.req('GET', `/api/admin/whatsapp/conversations/sim55${phone}`);
  assert.ok(conv.data.messages.some((m: any) => m.body === 'Olá Carla, em que posso ajudar?' && m.by_user));
  assert.equal((await adm.req('POST', `/api/admin/whatsapp/conversations/sim55${phone}/resolve`)).status, 200);
  const back = await sim(phone, { text: 'oi' });
  assert.ok(back.length > 0, 'robô voltou');
  const list = await adm.req('GET', '/api/admin/whatsapp');
  assert.ok(list.data.conversations.some((c: any) => c.phone === 'sim55' + phone));
});

test('atendimento desligado: corrida do app não chama mototaxista de verdade pelo WhatsApp', async () => {
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_driver_mode: 'todas', wa_driver_fallback_s: '0' } })).status, 200);
  const q = await pax.req('POST', '/api/quotes', { origin: { ...ORIG, text: 'Praça' }, dest: { ...DEST, text: 'Rodoviária' } });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  const r = await pax.req('POST', '/api/rides', { quote_id: q.data.quotes[0].id, payment_method: 'dinheiro' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  bot.runDriverFallback();
  assert.equal((db.prepare('SELECT COUNT(*) c FROM wa_driver_offers WHERE ride_id = ?').get(r.data.ride.id) as any).c, 0);
  await pax.req('POST', `/api/rides/${r.data.ride.id}/cancel`, { reason: 'teste' });
});

test('sem pedido em andamento: só "oi" ou localização recomeçam; "?" e "ok" recebem a dica', async () => {
  const phone = '44911110009';
  let out = await sim(phone, { text: 'oi', name: 'Ana Cliente' });
  assert.equal(out.at(-1).type, 'location_request');
  out = await sim(phone, { text: 'cancelar' });
  assert.match(bodies(out), /Pedido cancelado/);

  for (const [i, t] of ['?', 'ok', 'obrigado'].entries()) {
    out = await sim(phone, { text: t });
    assert.ok(!out.some(m => m.type === 'location_request'), `"${t}" não pede localização`);
    // a dica vai uma vez; repetida em seguida, o robô fica quieto (não parece mandar sozinho)
    if (i === 0) assert.match(bodies(out), /Mande \*oi\*/);
    else assert.equal(out.length, 0, `"${t}" não repete a dica`);
  }

  out = await sim(phone, { text: 'bom dia' });
  assert.equal(out[0].type, 'location_request', 'cumprimento recomeça');
  await sim(phone, { text: 'cancelar' });

  out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Embarque: \*?Praça Central/, 'localização já vale como embarque');
  await sim(phone, { text: 'cancelar' });
});

test('reação, figurinha não suportada e aviso de sistema: o robô não responde', async () => {
  const phone = '44911110010';
  await sim(phone, { text: 'oi', name: 'Bia' });   // nome do perfil vale: já pede o embarque
  const { handleInbound } = bot;
  for (const raw of ['reaction', 'unsupported', 'system']) {
    const before = (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE phone = ? AND direction = 'out'`).get('sim55' + phone) as any).c;
    await handleInbound({ phone: 'sim55' + phone, type: 'other', raw, waId: `x-${raw}-${Date.now()}` });
    const after = (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE phone = ? AND direction = 'out'`).get('sim55' + phone) as any).c;
    assert.equal(after, before, `${raw}: sem resposta`);
  }
  // no passo do embarque, "1" lembra o passo uma vez e não repete
  let out = await sim(phone, { text: '1' });
  assert.match(bodies(out), /localização/);
  out = await sim(phone, { text: '2' });
  // não repete o lembrete; na 2ª tentativa sem sucesso passa o número de uma pessoa real
  assert.equal(out.length, 1);
  assert.match(out[0].body, /fale com uma pessoa da VAIRO/);
  // áudio/foto: explica que não entende
  await handleInbound({ phone: 'sim55' + phone, type: 'other', raw: 'audio', waId: `x-audio-${Date.now()}` });
  const last = db.prepare(`SELECT body FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at DESC, rowid DESC`).get('sim55' + phone) as any;
  assert.match(last.body, /áudios/);
  await sim(phone, { text: 'cancelar' });
});

test('mensagens do robô: a central personaliza, o robô usa e dá para voltar ao padrão', async () => {
  assert.equal((await pax.req('GET', '/api/admin/whatsapp/messages')).status, 403);
  const list = await adm.req('GET', '/api/admin/whatsapp/messages');
  assert.equal(list.status, 200);
  const pe = list.data.messages.find((m: any) => m.key === 'pedir_embarque');
  assert.ok(pe && pe.vars.includes('nome') && !pe.custom);
  assert.match(pe.preview, /Maria/);

  // variável que não existe: recusado, nada salvo
  const bad = await adm.req('PUT', '/api/admin/whatsapp/messages', { messages: { pedir_embarque: 'Oi {nome}', embarque_ok: 'Ok {placa}' } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /\{placa\}/);
  assert.equal((await adm.req('GET', '/api/admin/whatsapp/messages')).data.messages.find((m: any) => m.key === 'pedir_embarque').custom, '');

  const ok = await adm.req('PUT', '/api/admin/whatsapp/messages', { messages: { pedir_embarque: 'E aí, {nome}! Manda tua localização 📍' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.changed, ['pedir_embarque']);
  const phone = '44911110011';
  const out = await sim(phone, { text: 'oi', name: 'Rafa Souza' });
  assert.equal(out.at(-1).body, 'E aí, Rafa! Manda tua localização 📍');
  await sim(phone, { text: 'cancelar' });

  // apagar o texto volta ao padrão
  await adm.req('PUT', '/api/admin/whatsapp/messages', { messages: { pedir_embarque: '' } });
  const again = (await adm.req('GET', '/api/admin/whatsapp/messages')).data.messages.find((m: any) => m.key === 'pedir_embarque');
  assert.equal(again.custom, '');
});

test('texto: variável vazia some sem deixar "Olá, !" nem linha em branco', async () => {
  const { waText } = await import('../server/whatsapp/messages.ts');
  assert.match(waText('boas_vindas', { nome: '', cidade: 'Assis' }), /^Olá! 👋/);
  const t = waText('motorista_aceitou', { motorista: 'João', avaliacao: '', moto: 'CG', placa: 'AAA1A11', tempo: '', codigo: '1234', pagamento: 'x' });
  assert.ok(!/\n\n\n/.test(t));
  assert.ok(!t.includes('{'));
});

test('nome: o robô pergunta na primeira corrida, entende "meu nome é…", não aceita "oi" e não pergunta de novo', async () => {
  const phone = '44911110012';
  let out = await sim(phone, { text: 'oi', name: '~💫✨' });       // perfil sem nome de verdade
  assert.match(out[0].body, /^Olá! 👋/, 'boas-vindas sem nome quebrado');
  assert.match(out[0].body, /Ao pedir, você concorda com os Termos/);
  assert.match(out[1].body, /Como você gostaria de ser chamado/);
  assert.equal(buttonsOf(out).length, 0, 'sem botão "Sou …" quando o perfil não tem nome');
  out = await sim(phone, { text: 'oi' });
  assert.match(bodies(out), /Não consegui entender o nome/);
  out = await sim(phone, { text: 'meu nome é joana de souza 😊' });
  assert.match(bodies(out), /Prazer, Joana!/);
  assert.equal(out.at(-1).type, 'location_request');
  const c = db.prepare('SELECT c.name, c.name_set, u.name uname FROM wa_contacts c JOIN users u ON u.id = c.user_id WHERE c.phone = ?').get('sim55' + phone) as any;
  assert.equal(c.name, 'Joana de Souza');
  assert.equal(c.uname, 'Joana de Souza', 'nome vai para a conta (o mototaxista vê)');
  assert.equal(c.name_set, 1);
  // o nome do perfil não substitui mais
  await sim(phone, { text: 'cancelar', name: 'Outro Nome' });
  assert.equal((db.prepare('SELECT name FROM wa_contacts WHERE phone = ?').get('sim55' + phone) as any).name, 'Joana de Souza');
  // próxima corrida: não pergunta de novo
  out = await sim(phone, { text: 'oi' });
  assert.equal(out[0].type, 'location_request');
  assert.match(out[0].body, /Joana/);
  await sim(phone, { text: 'cancelar' });
});

test('nome: com nome no perfil do WhatsApp não pergunta, já pede o embarque (um passo a menos)', async () => {
  const phone = '44911110013';
  let out = await sim(phone, { text: 'oi', name: 'Pedro Alves' });
  assert.equal(buttonsOf(out).length, 0, 'sem pergunta do nome');
  assert.equal(out.at(-1).type, 'location_request');
  assert.match(out.at(-1).body, /Onde você está, Pedro\?/);
  out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Embarque: \*?Praça Central/);
  const c = db.prepare('SELECT c.name, c.name_set, u.name uname FROM wa_contacts c JOIN users u ON u.id = c.user_id WHERE c.phone = ?').get('sim55' + phone) as any;
  assert.equal(c.name, 'Pedro Alves'); assert.equal(c.name_set, 1); assert.equal(c.uname, 'Pedro Alves', 'o mototaxista vê o nome');
  await sim(phone, { text: 'cancelar' });
  // "meu nome é…" no meio do pedido corrige o nome e repete o passo
  await sim(phone, { text: 'oi' });
  out = await sim(phone, { text: 'meu nome é Pedro Henrique' });
  assert.match(bodies(out), /Prazer, Pedro!/);
  assert.equal(out.at(-1).type, 'location_request');
  assert.equal((db.prepare('SELECT name FROM wa_contacts WHERE phone = ?').get('sim55' + phone) as any).name, 'Pedro Henrique');
  await sim(phone, { text: 'cancelar' });
});

test('primeira corrida, perfil sem nome: localização mandada antes do nome vale como embarque', async () => {
  const phone = '44911110041';
  let out = await sim(phone, { text: 'oi', name: '🙂' });
  assert.match(bodies(out), /Como você gostaria de ser chamado/);
  out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Não consegui entender o nome/);
  out = await sim(phone, { text: 'Pedro' });
  assert.match(bodies(out), /Prazer, Pedro!/);
  assert.match(bodies(out), /Embarque: \*?Praça Central/);
  await sim(phone, { text: 'cancelar' });
});

test('caso real: "As corridas é 6 reais?" não vira nome; responde o preço e segue com o botão', async () => {
  const phone = '44911110042';
  let out = await sim(phone, { text: 'oi', name: '✨' });
  assert.match(bodies(out), /Como você gostaria de ser chamado/);
  out = await sim(phone, { text: 'As corridas e 6 reais' });
  assert.ok(!/Prazer, As/.test(bodies(out)), 'pergunta não vira nome');
  assert.match(bodies(out), /A corrida começa em \*R\$/);
  assert.match(bodies(out), /Como você gostaria de ser chamado/, 'volta a perguntar o nome');
  assert.equal((db.prepare('SELECT name_set FROM wa_contacts WHERE phone = ?').get('sim55' + phone) as any).name_set, 0);
  out = await sim(phone, { text: 'Ana' });
  assert.equal(out.at(-1).type, 'location_request');
  // no passo do embarque, perguntou o preço: responde e manda o botão de novo
  out = await sim(phone, { text: 'quanto fica a corrida?' });
  assert.match(bodies(out), /A corrida começa em/);
  assert.equal(out.at(-1).type, 'location_request');
  // tocou no botão "Sou …" de uma mensagem antiga: não trava, repete o passo com o botão
  out = await sim(phone, { button_id: 'nome_perfil', button_title: 'Sou Ana' });
  assert.equal(out.at(-1).type, 'location_request');
  assert.ok(!/📎/.test(bodies(out)));
  await sim(phone, { text: 'cancelar' });
  assert.equal(bot.cleanName('As corridas e 6 reais'), '');
  assert.equal(bot.cleanName('quanto é a corrida?'), '');
  assert.equal(bot.cleanName('quero uma moto'), '');
});

test('cliente parou em "Onde você está?": o robô chama uma vez, com o botão', async () => {
  const phone = '44911110043';
  await sim(phone, { text: 'oi', name: 'Leandro' });
  const p = 'sim55' + phone;
  assert.equal(bot.remindStalled(), 0, 'cedo demais');
  // passaram 5 minutos sem resposta
  db.prepare('UPDATE wa_sessions SET updated_at = updated_at - 5 * 60000 WHERE phone = ?').run(p);
  db.prepare("UPDATE wa_messages SET at = at - 5 * 60000 WHERE phone = ?").run(p);
  assert.equal(bot.remindStalled(), 1);
  const last = db.prepare(`SELECT type, body FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at DESC, rowid DESC`).get(p) as any;
  assert.equal(last.type, 'location_request');
  assert.match(last.body, /Ainda quer a moto, Leandro\?/);
  assert.match(last.body, /Rua Paraná, 500/);
  assert.equal(bot.remindStalled(), 0, 'só uma vez');
  // respondeu: segue normal
  const out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Embarque: \*?Praça Central/);
  await sim(phone, { text: 'cancelar' });
});

test('cleanName', async () => {
  const { cleanName } = bot;
  assert.equal(cleanName('MARIA DA SILVA'), 'Maria da Silva');
  assert.equal(cleanName('me chamo Zé'), 'Zé');
  assert.equal(cleanName('João123'), 'João');
  assert.equal(cleanName('ok'), '');
  assert.equal(cleanName('👍'), '');
  assert.equal(cleanName('a'), '');
});

test('primeiro contato: sem botão de aceitar Termos; aceite registrado e links na boas-vindas', async () => {
  const phone = '44911110014';
  const out = await sim(phone, { text: 'quero uma corrida', name: 'Lia' });
  assert.match(out[0].body, /Olá, Lia! 👋/);
  assert.match(out[0].body, /\/termos/);
  assert.match(out[0].body, /\/privacidade/);
  assert.equal(buttonsOf(out).filter((b: any) => b.id.startsWith('termos')).length, 0);
  const c = db.prepare('SELECT terms_at, user_id FROM wa_contacts WHERE phone = ?').get('sim55' + phone) as any;
  assert.ok(c.terms_at, 'aceite registrado com data');
  await sim(phone, { text: 'Lia' });
  const u = db.prepare('SELECT terms_accepted_at FROM users WHERE id = ?').get(contactUser(phone)) as any;
  assert.ok(u?.terms_accepted_at, 'conta com o aceite dos Termos');
  await sim(phone, { text: 'cancelar' });
});

test('atendimento humano: número passado no erro, ao pedir atendente e quando o cliente trava; configurável', async () => {
  const sc = bot.supportContact();
  assert.deepEqual(sc, { telefone: '(44) 8828-5423', link: 'https://wa.me/554488285423' });
  // cliente pede atendente: central + número
  const phone = '44911110015';
  await sim(phone, { text: 'oi', name: 'Rui' });
  await sim(phone, { text: 'Rui' });
  let out = await sim(phone, { text: 'atendente' });
  assert.match(bodies(out), /atendente da VAIRO/);
  assert.match(bodies(out), /\(44\) 8828-5423/);
  assert.match(bodies(out), /wa\.me\/554488285423/);
  await adm.req('POST', `/api/admin/whatsapp/conversations/sim55${phone}/resolve`);

  // endereço fora da área (erro): número junto (outro cliente; o mesmo número não é repetido em 10 min)
  const p2 = '44911110016';
  await sim(p2, { text: 'oi', name: 'Eva' });
  await sim(p2, { text: 'Eva' });
  out = await sim(p2, { lat: -23.55, lng: -46.63, address: 'São Paulo' });
  assert.match(bodies(out), /fora da área/);
  assert.match(bodies(out), /fale com uma pessoa da VAIRO/);
  await sim(p2, { text: 'cancelar' });

  // central troca o número (aceita com máscara) ou desliga
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_support_phone: '(44) 98828-5423' } })).status, 200);
  assert.deepEqual(bot.supportContact(), { telefone: '(44) 98828-5423', link: 'https://wa.me/5544988285423' });
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_support_phone: '123' } })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_support_phone: '' } })).status, 200);
  assert.equal(bot.supportContact(), null);
  await adm.req('PUT', '/api/admin/whatsapp', { settings: { wa_support_phone: '4488285423' } });
});

test('busca do robô: entende "quero ir para a cidade de Tupanci" e sugere a cidade certa', async () => {
  const { cleanQuery, matchCities } = await import('../server/whatsapp/smart-search.ts');
  assert.equal(cleanQuery('quero ir para a cidade de Tupanci'), 'Tupanci');
  assert.equal(matchCities('tupanci')[0].name, 'Tupãssi');
  assert.equal(matchCities('me leva pra cascavél por favor')[0].name, 'Cascavel');
  assert.equal(matchCities('assis chatobriand')[0].name, 'Assis Chateaubriand');
  const ruaEm = matchCities('rua das flores 120 tupãssi')[0];
  assert.equal(ruaEm.name, 'Tupãssi');
  assert.match(ruaEm.rest, /^rua das flores/);
  assert.equal(matchCities('quero ir no hospital').length, 0, 'palavra comum não vira cidade');

  const phone = '44911110020';
  await sim(phone, { text: 'oi', name: 'Lucia Teste' });
  await sim(phone, { text: 'Lucia' });
  await sim(phone, { ...ORIG, address: 'Praça Central' });
  let out = await sim(phone, { text: 'quero ir para a cidade de Tupanci' });
  const list = out.at(-1);
  assert.equal(list.type, 'list');
  assert.match(list.body, /Tupãssi/);
  const rows = list.payload.list.rows;
  assert.match(rows[0].title, /Tupãssi/);
  out = await sim(phone, { button_id: rows[0].id, button_title: rows[0].title });
  assert.match(bodies(out), /Destino: \*?Tupãssi - PR \(centro\)/);
  assert.ok(out.some((m: any) => m.payload.buttons?.buttons?.some((b: any) => b.id.startsWith('cat:'))), 'mostra o preço');
  await sim(phone, { text: 'cancelar' });
});

test('chamada pelo WhatsApp: só mototaxistas perto do embarque (quem está a 800 km não recebe)', async () => {
  // A em São Paulo, B em Assis
  db.prepare('UPDATE drivers SET online = 0, last_lat = -23.55, last_lng = -46.63 WHERE user_id = ?').run(drvAId);
  db.prepare('UPDATE drivers SET online = 0, last_lat = -24.4160, last_lng = -53.5220 WHERE user_id = ?').run(drvBId);
  const phone = '44911110021';
  await orderUntilPayment(phone);
  await sim(phone, { button_id: 'pay:dinheiro', button_title: 'Dinheiro' });
  const ride = db.prepare('SELECT * FROM rides WHERE passenger_id = ? ORDER BY requested_at DESC').get(contactUser(phone)) as any;
  bot.runDriverFallback();
  const offers = db.prepare('SELECT * FROM wa_driver_offers WHERE ride_id = ?').all(ride.id) as any[];
  assert.ok(offers.some(o => o.driver_id === drvBId), 'quem está perto é chamado');
  assert.ok(!offers.some(o => o.driver_id === drvAId), 'quem está em São Paulo não é chamado');
  const b = offers.find(o => o.driver_id === drvBId);
  assert.ok(b.dist_m < 2000);
  assert.equal(b.via, 'botao');
  await sim(phone, { text: 'cancelar' });
});

test('chamada recusada pela Meta fica registrada com o motivo (e a central vê)', async () => {
  const realFetch = globalThis.fetch;
  dbMod.setCredential('WA_PHONE_NUMBER_ID', '1234567890', uid('dono-wa@teste.com'));
  dbMod.setCredential('WA_ACCESS_TOKEN', 'token-falso', uid('dono-wa@teste.com'));
  dbMod.setSetting('wa_enabled', '1');
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.includes('graph.facebook.com')) {
      return new Response(JSON.stringify({ error: { message: '(#132001) Template name does not exist in the translation' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    // corrida "de verdade" (passageiro do app), mototaxista B perto e sem janela de 24 h: vai por modelo
    dbMod.setSetting('wa_driver_mode', 'todas');
    dbMod.setSetting('wa_driver_fallback_s', '0');
    const q = await pax.req('POST', '/api/quotes', { origin: { ...ORIG, text: 'Praça' }, dest: { ...DEST, text: 'Rodoviária' } });
    const r = await pax.req('POST', '/api/rides', { quote_id: q.data.quotes[0].id, payment_method: 'dinheiro' });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    bot.runDriverFallback();
    await new Promise(res => setTimeout(res, 100));
    const o = db.prepare('SELECT * FROM wa_driver_offers WHERE ride_id = ? AND driver_id = ?').get(r.data.ride.id, drvBId) as any;
    assert.equal(o.via, 'modelo');
    assert.equal(o.status, 'falhou');
    assert.match(o.error, /Template name does not exist/);
    const calls = await adm.req('GET', '/api/admin/whatsapp/driver-calls');
    assert.equal(calls.status, 200);
    assert.ok(calls.data.calls.some((c: any) => c.status === 'falhou' && /Template/.test(c.error)));
    assert.match(calls.data.failed[0].error, /Template/);
    await pax.req('POST', `/api/rides/${r.data.ride.id}/cancel`, { reason: 'teste' });
  } finally {
    globalThis.fetch = realFetch;
    dbMod.setSetting('wa_enabled', '0');
    dbMod.setSetting('wa_driver_mode', 'whatsapp');
    dbMod.setSetting('wa_driver_fallback_s', '45');
  }
});

test('mototaxista manda mensagem para a VAIRO: ativa as chamadas por 24 h; "passageiro" pede corrida', async () => {
  const phone = '44988880002';                         // telefone do cadastro do mototaxista B
  let out = await sim(phone, { text: 'bom dia' });
  assert.match(bodies(out), /Nas próximas \*24 horas\* as chamadas/);
  out = await sim(phone, { text: 'passageiro' });
  assert.ok(!/24 horas/.test(bodies(out)), 'não repete o aviso de mototaxista');
  out = await sim(phone, { text: 'oi', name: 'Tiao' });
  assert.ok(out.length > 0, 'segue como passageiro');
});

test('diagnóstico: número do WhatsApp sem o 9 casa com o cadastro; quem está longe aparece como "não recebe"', async () => {
  // B (cadastro (44) 98888-0002) falou com a VAIRO por um número sem o 9
  db.prepare(`INSERT OR REPLACE INTO wa_contacts (phone, name, last_in_at, created_at) VALUES ('554488880002', 'Tiao', ?, ?)`).run(Date.now(), Date.now());
  db.prepare('UPDATE drivers SET last_lat = -23.55, last_lng = -46.63 WHERE user_id = ?').run(drvAId);   // A em São Paulo
  db.prepare('UPDATE drivers SET last_lat = -24.4160, last_lng = -53.5220 WHERE user_id = ?').run(drvBId);
  const d = await adm.req('GET', '/api/admin/whatsapp/driver-diagnostics');
  assert.equal(d.status, 200);
  const b = d.data.drivers.find((x: any) => x.driver_id === drvBId);
  assert.equal(b.window_open, true, 'janela aberta mesmo com o número sem o 9');
  assert.equal(b.wa_phone, '554488880002');
  assert.equal(b.status, 'recebe');
  const a = d.data.drivers.find((x: any) => x.driver_id === drvAId);
  assert.equal(a.status, 'nao_recebe');
  assert.ok(a.problems.some((p: string) => /longe/.test(p)));
  assert.equal((await pax.req('GET', '/api/admin/whatsapp/driver-diagnostics')).status, 403);
});

test('testar chamada: mostra a resposta da Meta na hora (modelo recusado)', async () => {
  const realFetch = globalThis.fetch;
  dbMod.setSetting('wa_enabled', '1');
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.includes('graph.facebook.com')) {
      return new Response(JSON.stringify({ error: { message: '(#132000) Number of parameters does not match the expected number of params' } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    const r = await adm.req('POST', `/api/admin/whatsapp/test-driver-call/${drvAId}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, false);
    assert.equal(r.data.via, 'modelo', 'A não falou com a VAIRO: vai por modelo');
    assert.match(r.data.error, /Number of parameters/);
    // B falou com a VAIRO (número sem o 9): o teste vai com botão para esse número
    const rb = await adm.req('POST', `/api/admin/whatsapp/test-driver-call/${drvBId}`);
    assert.equal(rb.data.via, 'botao');
    assert.equal(rb.data.phone, '554488880002');
  } finally {
    globalThis.fetch = realFetch;
    dbMod.setSetting('wa_enabled', '0');
  }
  // o mototaxista toca no botão do teste
  const out = await sim('4488880002', { button_id: 'ACEITAR:TESTE', button_title: 'Aceitar corrida' });
  assert.match(bodies(out), /Teste recebido/);
});

// ---------------------------------------------------------------
// Cenários de clientes reais: o robô sempre responde e não trava
// ---------------------------------------------------------------
const outCount = (phone: string) => (db.prepare(`SELECT COUNT(*) c FROM wa_messages WHERE phone = ? AND direction = 'out'`).get('sim55' + phone) as any).c;

test('primeira mensagem já é a localização de fora da área: responde com o motivo (antes ficava mudo)', async () => {
  const phone = '44911110030';
  let out = await sim(phone, { lat: -23.55, lng: -46.63, address: 'Avenida Paulista' });   // São Paulo
  assert.match(bodies(out), /Como você gostaria de ser chamado/);
  out = await sim(phone, { text: 'Rita' });
  assert.match(bodies(out), /fora da área de atendimento/);
  assert.ok(!/Algo deu errado/.test(bodies(out)));
});

test('cliente sem pedido escreve o que quer ("preciso de uma moto pra ir no mercado"): começa o pedido', async () => {
  const phone = '44911110031';
  await sim(phone, { text: 'oi', name: 'Gabi' });
  await sim(phone, { text: 'Gabi' });
  await sim(phone, { text: 'cancelar' });
  let out = await sim(phone, { text: 'preciso de uma moto pra ir no mercado' });
  assert.equal(out.at(-1)?.type, 'location_request', 'pergunta onde está');
  await sim(phone, { text: 'cancelar' });
  out = await sim(phone, { text: 'ok' });
  assert.match(bodies(out), /Mande \*oi\*/, '"ok" só recebe a dica');
});

test('pedido parado há 2 horas continua de onde parou (antes pedia "mande oi")', async () => {
  const phone = '44911110032';
  await sim(phone, { text: 'oi', name: 'Bruna' });
  await sim(phone, { text: 'Bruna' });
  db.prepare('UPDATE wa_sessions SET updated_at = ? WHERE phone = ?').run(Date.now() - 2 * 3600_000, 'sim55' + phone);
  const out = await sim(phone, { ...ORIG, address: 'Praça Central' });
  assert.match(bodies(out), /Embarque: \*?Praça Central/);
  await sim(phone, { text: 'cancelar' });
});

test('atendente que não responde em 30 min: o robô volta a atender (antes o cliente ficava sem resposta)', async () => {
  const phone = '44911110033';
  await sim(phone, { text: 'oi', name: 'Paulo' });
  await sim(phone, { text: 'Paulo' });
  await sim(phone, { text: 'atendente' });
  assert.equal((await sim(phone, { text: 'alguém aí?' })).length, 0, 'logo depois: a central está atendendo');
  db.prepare('UPDATE wa_sessions SET updated_at = ? WHERE phone = ?').run(Date.now() - 31 * 60_000, 'sim55' + phone);
  const out = await sim(phone, { text: 'oi' });
  assert.ok(out.length > 0, 'robô respondeu');
  assert.equal((db.prepare('SELECT human FROM wa_sessions WHERE phone = ?').get('sim55' + phone) as any).human, 0);
  await sim(phone, { text: 'cancelar' });
});

test('maratona de mensagens estranhas: toda mensagem de texto recebe resposta e nenhuma dá erro', async () => {
  const phone = '44911110034';
  const msgs: any[] = [
    { text: 'Boa noite', name: 'Zé da Silva' }, { text: '👍' }, { text: 'meu nome é José' }, { text: '?' },
    { text: 'to na praça' }, { button_id: 'opt:99', button_title: 'coisa' }, { text: 'rua sem nome 0' },
    { text: 'quero ir pra cidade de tupanci' }, { button_id: 'cat:inexistente', button_title: 'Econômica' },
    { text: 'cancelar' }, { text: 'kkkk' }, { text: 'quero uma corrida' }, { text: 'atendente' },
  ];
  for (const m of msgs) {
    const before = outCount(phone);
    const out = await sim(phone, m);
    assert.ok(!/Algo deu errado/.test(bodies(out)), `sem erro para ${JSON.stringify(m)}`);
    if (m.text && !['👍', '?', 'kkkk'].includes(m.text)) assert.ok(outCount(phone) > before, `respondeu a ${JSON.stringify(m)}`);
  }
});
