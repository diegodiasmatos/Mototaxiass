/**
 * Tarifa noturna: +60% das 21:00 às 07:00 (horário de Assis, America/Sao_Paulo),
 * calculada no servidor, gravada na corrida e com a comissão de 15% sobre o
 * total. Passageiro e mototaxista veem só o preço final; a decomposição fica
 * na central. O horário é simulado deslocando o relógio do
 * servidor (que roda neste mesmo processo) — nunca o do aparelho.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-noite@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-noite-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-noturna';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-noite-'));

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const fares = await import('../server/fares.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

// ---------- relógio do servidor ----------
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
/** Põe o relógio do servidor em "AAAA-MM-DD HH:MM" no horário de Assis (UTC−3). */
function at(hhmm: string, day = '2026-12-01') {
  offset = Date.parse(`${day}T${hhmm}:00-03:00`) - realNow();
}
const ts = (hhmm: string, day = '2026-12-01') => Date.parse(`${day}T${hhmm}-03:00`);

let base = '';
let close: () => Promise<void>;
function actor() {
  let cookie = '';
  return {
    async req(method: string, p: string, body?: unknown) {
      const r = await fetch(base + p, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const m = /^amt_session=([^;]*)/.exec(c);
        if (m) cookie = m[1] ? `amt_session=${m[1]}` : '';
      }
      let data: any = {};
      try { data = await r.json(); } catch { }
      return { status: r.status, data };
    },
  };
}
const jpeg = () => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;
const ORIGIN = { lat: -24.4156, lng: -53.5216, text: 'Centro, Assis Chateaubriand' };
const DEST = { lat: -24.4450, lng: -53.5400, text: 'Jardim Paraná, Assis Chateaubriand' };
const pax = actor(), drv = actor(), adm = actor();

before(async () => {
  at('12:00');
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'noite.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  await adm.req('POST', '/api/auth/login', { email: 'dono-noite@teste.com', password: 'senha-admin-noite-teste' });
  await pax.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Nora Noturna',
    phone: '(44) 90000-3131', email: 'nora@noite.test', password: 'senha12345' });
  await drv.req('POST', '/api/auth/register', { role: 'driver', accept_terms: true, name: 'Nilo Mototaxista',
    cpf: '529.982.247-25', phone: '(44) 90000-3232', email: 'nilo@noite.test', password: 'senha12345' });
  await drv.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', cnh_first_date: '2012-05-10', decl_cat_a_ear: true,
    address: 'Rua A, 10', moto_plate: 'ABC-1D23', moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022',
    moto_color: 'Preta', documents: { cnh: jpeg(), crlv: jpeg(), selfie: jpeg() },
  });
  const id = (db.prepare(`SELECT id FROM users WHERE email = 'nilo@noite.test'`).get() as any).id;
  await adm.req('POST', `/api/admin/drivers/${id}/review`, { action: 'approve' });
});
after(async () => { Date.now = realNow; await close(); });

// ================= regra de horário =================

test('configuração inicial: ativada, 60%, das 21:00 às 07:00', () => {
  assert.deepEqual(fares.nightRule(), { enabled: true, pct: 60, start: '21:00', end: '07:00' });
});

test('horários da solicitação (America/Sao_Paulo)', () => {
  const casos: [string, boolean][] = [
    ['20:59', false], ['21:00', true], ['22:30', true], ['23:59', true],
    ['00:00', true], ['03:00', true], ['06:59', true], ['07:00', false], ['07:01', false],
  ];
  for (const [h, noite] of casos) {
    const p = fares.priceAt(1000, ts(`${h}:00`));
    assert.equal(fares.isNight(ts(`${h}:00`)), noite, h);
    assert.equal(p.price_cents, noite ? 1600 : 1000, h);
  }
  // limites ao segundo: 20:59:59 normal, 06:59:59 noturna, 07:00:00 normal
  assert.equal(fares.isNight(ts('20:59:59')), false);
  assert.equal(fares.isNight(ts('06:59:59')), true);
  assert.equal(fares.isNight(ts('07:00:00')), false);
  // o fuso é o de Assis, não o do servidor: 00:30 UTC = 21:30 em Assis
  assert.equal(fares.isNight(Date.parse('2026-12-02T00:30:00Z')), true);
  assert.equal(fares.isNight(Date.parse('2026-12-01T23:30:00Z')), false);   // 20:30 em Assis
});

test('corrida de R$ 10,00 à noite: R$ 6,00 de adicional, total R$ 16,00, comissão R$ 2,40', () => {
  const p = fares.applySurcharge(1000, 60);
  assert.deepEqual(p, { base_price_cents: 1000, night_pct: 60, night_cents: 600, price_cents: 1600 });
  const s = fares.splitCommission(p.price_cents, 15);
  assert.equal(s.commission_cents, 240);
  assert.equal(s.driver_cents, 1360);
  // arredondamento ao centavo
  assert.equal(fares.applySurcharge(1155, 60).price_cents, 1848);
});

test('faixa que não atravessa a meia-noite e regra desligada', () => {
  const r = { enabled: true, pct: 30, start: '18:00', end: '20:00' };
  assert.equal(fares.isNight(ts('17:59:59'), r), false);
  assert.equal(fares.isNight(ts('18:00:00'), r), true);
  assert.equal(fares.isNight(ts('20:00:00'), r), false);
  assert.equal(fares.isNight(ts('22:00:00'), { ...r, enabled: false }), false);
  assert.equal(fares.isNight(ts('22:00:00'), { enabled: true, pct: 0, start: '21:00', end: '07:00' }), false);
});

// ================= cotação → pedido → corrida =================

async function quote() {
  const q = await pax.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  return q.data;
}
/** Decomposição gravada (o que a central vê). */
const qrow = (qid: string) => db.prepare('SELECT base_price_cents, night_pct, night_cents, price_cents FROM ride_quotes WHERE id = ?').get(qid) as any;
const NIGHT_KEYS = ['night', 'night_pct', 'night_cents', 'base_price_cents'];
/** Nada de adicional noturno nas respostas para passageiro e mototaxista. */
function assertNoNight(obj: any, where: string) {
  const txt = JSON.stringify(obj);
  for (const k of NIGHT_KEYS) assert.ok(!txt.includes(`"${k}"`), `${where} não deve trazer ${k}`);
  assert.doesNotMatch(txt, /noturn/i, where);
}
async function request(q: any, method = 'dinheiro') {
  return pax.req('POST', '/api/rides', { quote_id: q.quotes[0].id, payment_method: method });
}
async function runRide(rid: string) {
  await drv.req('POST', `/api/driver/rides/${rid}/accept`);
  await drv.req('POST', `/api/driver/rides/${rid}/arrived`);
  const code = (await pax.req('GET', `/api/rides/${rid}`)).data.ride.boarding_code;
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/start`, { code })).status, 200);
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/complete`)).status, 200);
  assert.equal((await pax.req('POST', `/api/rides/${rid}/confirm`)).status, 200);
}
const online = async () => { await drv.req('POST', '/api/driver/online', { online: true }); await drv.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 }); };
const ledger = (rid: string) => Object.fromEntries((db.prepare('SELECT kind, amount_cents FROM financial_transactions WHERE ride_id = ?').all(rid) as any[]).map(x => [x.kind, x.amount_cents]));

test('de dia: sem adicional', async () => {
  at('14:00');
  const q = await quote();
  const g = qrow(q.quotes[0].id);
  assert.deepEqual([g.night_pct, g.night_cents, g.price_cents], [0, 0, g.base_price_cents]);
  assert.equal(q.quotes[0].price_cents, g.price_cents);
});

test('à noite em dinheiro: valor normal, adicional e total gravados; comissão de 15% sobre o total como dívida', async () => {
  at('22:30'); await online();
  const q = await quote();
  // o passageiro recebe só o preço final (sem decomposição nem aviso)
  assertNoNight(q, 'cotação do passageiro');
  const e = { ...qrow(q.quotes[0].id) };
  assert.equal(q.quotes[0].price_cents, e.price_cents);
  assert.equal(e.night_pct, 60);
  assert.equal(e.price_cents, Math.round(e.base_price_cents * 1.6));
  assert.equal(e.night_cents, e.price_cents - e.base_price_cents);
  const r = await request(q);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const ride = r.data.ride;
  assertNoNight(r.data, 'corrida do passageiro');
  // o pedido grava o MESMO valor mostrado na cotação
  assert.equal(ride.price_cents, e.price_cents);
  const gr = db.prepare('SELECT base_price_cents, night_pct, night_cents, price_cents FROM rides WHERE id = ?').get(ride.id) as any;
  assert.deepEqual({ ...gr }, { base_price_cents: e.base_price_cents, night_pct: 60, night_cents: e.night_cents, price_cents: e.price_cents });
  // o mototaxista também não vê o adicional, só quanto recebe
  const offers = await drv.req('GET', '/api/driver/offers');
  assertNoNight(offers.data, 'chamadas do mototaxista');
  await runRide(ride.id);
  assertNoNight((await drv.req('GET', '/api/driver/me')).data, 'tela do mototaxista');
  assertNoNight((await pax.req('GET', `/api/rides/${ride.id}`)).data, 'histórico do passageiro');
  // a central vê o detalhe
  const adm1 = await adm.req('GET', `/api/admin/rides/${ride.id}`);
  assert.deepEqual([adm1.data.ride.base_price_cents, adm1.data.ride.night_pct, adm1.data.ride.night_cents],
    [e.base_price_cents, 60, e.night_cents]);
  const l = ledger(ride.id);
  const com = Math.round(e.price_cents * 0.15);
  assert.equal(l.cobranca, e.price_cents);
  assert.equal(l.comissao, com);
  assert.equal(l.divida_comissao, com);                     // uma comissão só, sobre o total
  assert.equal(l.repasse_devido, undefined);
  const row = db.prepare('SELECT commission_cents, driver_cents FROM rides WHERE id = ?').get(ride.id) as any;
  assert.deepEqual([row.commission_cents, row.driver_cents], [com, e.price_cents - com]);
});

test('à noite digital (Pix de teste): cobrança no total; mototaxista recebe 85% do total', async () => {
  at('03:00', '2026-12-02'); await online();
  const q = await quote();
  const e = qrow(q.quotes[0].id);
  const r = await request(q, 'pix');
  assert.equal(r.status, 201, JSON.stringify(r.data));
  // a cobrança no provedor é do total com adicional
  assert.equal((db.prepare('SELECT amount_cents FROM payments WHERE ride_id = ?').get(r.data.ride.id) as any).amount_cents, e.price_cents);
  await pax.req('POST', `/api/rides/${r.data.ride.id}/payment/test-approve`);
  await runRide(r.data.ride.id);
  const l = ledger(r.data.ride.id);
  const com = Math.round(e.price_cents * 0.15);
  assert.equal(l.comissao, com);
  assert.equal(l.repasse_devido, e.price_cents - com);
  assert.equal(l.divida_comissao, undefined);
});

test('corrida que atravessa a meia-noite ou as 07:00 mantém o preço do pedido', async () => {
  // pedida às 20:58 (normal), concluída depois das 21:00: continua normal
  at('20:58', '2026-12-03'); await online();
  let q = await quote(); let r = await request(q);
  assert.equal(r.status, 201);
  at('21:20', '2026-12-03'); await online();
  await runRide(r.data.ride.id);
  let row = db.prepare('SELECT price_cents, night_pct, base_price_cents FROM rides WHERE id = ?').get(r.data.ride.id) as any;
  assert.deepEqual([row.night_pct, row.price_cents], [0, row.base_price_cents]);
  // pedida às 23:55 e concluída 00:15: +60%, igual ao pedido
  at('23:55', '2026-12-03'); await online();
  q = await quote(); r = await request(q);
  const total = q.quotes[0].price_cents;
  assert.equal(qrow(q.quotes[0].id).night_pct, 60);
  at('00:15', '2026-12-04'); await online();
  await runRide(r.data.ride.id);
  row = db.prepare('SELECT price_cents, night_pct FROM rides WHERE id = ?').get(r.data.ride.id) as any;
  assert.deepEqual([row.night_pct, row.price_cents], [60, total]);
  // pedida às 06:58 (noite) e concluída 07:10 (dia): mantém +60%
  at('06:58', '2026-12-04'); await online();
  q = await quote(); r = await request(q);
  at('07:10', '2026-12-04'); await online();
  await runRide(r.data.ride.id);
  assert.equal((db.prepare('SELECT night_pct FROM rides WHERE id = ?').get(r.data.ride.id) as any).night_pct, 60);
});

test('a faixa virou entre a cotação e o pedido: pedido recusado, app recalcula', async () => {
  at('20:59', '2026-12-05'); await online();
  const q = await quote();
  assert.equal(qrow(q.quotes[0].id).night_pct, 0);
  at('21:00', '2026-12-05');
  const r = await request(q);
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'tarifa_mudou');
  assert.match(r.data.error, /preço desta corrida mudou/);
  assert.doesNotMatch(r.data.error, /noturn/i);
  const q2 = await quote();
  assert.equal(qrow(q2.quotes[0].id).night_pct, 60);
  const r2 = await request(q2);
  assert.equal(r2.status, 201);
  assert.equal(r2.data.ride.price_cents, q2.quotes[0].price_cents);
  // e ao contrário, às 07:00
  await pax.req('POST', `/api/rides/${r2.data.ride.id}/cancel`, { reason: 'teste' });
  at('06:59', '2026-12-06'); const q3 = await quote();
  at('07:00', '2026-12-06'); const r3 = await request(q3);
  assert.equal(r3.status, 409);
  assert.equal(r3.data.code, 'tarifa_mudou');
});

test('corrida noturna cancelada: nenhuma comissão', async () => {
  at('23:00', '2026-12-06'); await online();
  const r = await request(await quote());
  assert.equal(r.status, 201);
  assert.equal((db.prepare('SELECT night_pct FROM rides WHERE id = ?').get(r.data.ride.id) as any).night_pct, 60);
  await drv.req('POST', `/api/driver/rides/${r.data.ride.id}/accept`);
  assert.equal((await pax.req('POST', `/api/rides/${r.data.ride.id}/cancel`, { reason: 'desisti' })).status, 200);
  assert.deepEqual(ledger(r.data.ride.id), {});
});

test('central: ativar, desativar e alterar; corridas já pedidas não mudam; só administrador', async () => {
  at('22:00', '2026-12-07'); await online();
  // a sessão da central dura 12 h e o relógio andou dias: entra de novo
  await adm.req('POST', '/api/auth/login', { email: 'dono-noite@teste.com', password: 'senha-admin-noite-teste' });
  const q = await quote(); const r = await request(q);
  const before = db.prepare('SELECT price_cents, night_pct FROM rides WHERE id = ?').get(r.data.ride.id) as any;
  // validações
  assert.equal((await pax.req('PUT', '/api/admin/settings', { settings: { night_fare_pct: 10 } })).status, 403);
  assert.equal((await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_pct: 300 } })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_start: '25:00' } })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_start: '07:00' } })).status, 400);  // igual ao fim
  // muda para 50%, das 22:00 às 06:00
  const ok = await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_pct: 50, night_fare_start: '22:00', night_fare_end: '06:00' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(db.prepare(`SELECT 1 FROM admin_audit_logs WHERE action = 'settings_update' AND details LIKE '%night_fare_pct=50%'`).get());
  const after = db.prepare('SELECT price_cents, night_pct FROM rides WHERE id = ?').get(r.data.ride.id) as any;
  assert.deepEqual(after, before);                          // corrida já pedida não muda
  await pax.req('POST', `/api/rides/${r.data.ride.id}/cancel`, { reason: 'teste' });
  const pctOf = async () => qrow((await quote()).quotes[0].id).night_pct;
  at('21:30', '2026-12-07'); assert.equal(await pctOf(), 0);     // antes das 22:00
  at('22:30', '2026-12-07'); assert.equal(await pctOf(), 50);
  // desativar
  await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_enabled: false } });
  assert.equal(await pctOf(), 0);
  // calculadora da central simula a noturna
  await adm.req('PUT', '/api/admin/settings', { settings: { night_fare_enabled: true, night_fare_pct: 60, night_fare_start: '21:00', night_fare_end: '07:00' } });
  const calc = await adm.req('POST', '/api/admin/calc', { category: 'economica', distance_km: 2, night: true });
  assert.equal(calc.data.price_cents, Math.round(calc.data.base_price_cents * 1.6));
  // a página pública não fala da tarifa noturna (só a central vê a regra)
  assertNoNight((await pax.req('GET', '/api/public/fares')).data, 'tarifas públicas');
  const st = await adm.req('GET', '/api/admin/settings');
  assert.deepEqual([st.data.settings.night_fare_enabled, st.data.settings.night_fare_pct, st.data.settings.night_fare_start, st.data.settings.night_fare_end], ['1', '60', '21:00', '07:00']);
});
