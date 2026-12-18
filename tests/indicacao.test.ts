/**
 * Indique um amigo: código pessoal, registro de quem indicou quem (a prova),
 * desconto do amigo, prêmio de corrida grátis até R$ 10 depois da 1ª corrida
 * concluída do amigo, travas contra fraude e controle da central.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-ind@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-ind-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-indicacao';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-ind-'));

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const pay = await import('../server/payments.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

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
const fakeDoc = () => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;
const uid = (email: string) => (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as any).id as string;

const adm = actor(), drv = actor(), ana = actor(), bia = actor(), cris = actor(), dani = actor();
let drvId = '';
const ORIGIN = { lat: -24.4156, lng: -53.5216, text: 'Centro, Assis Chateaubriand' };
const DEST = { lat: -24.4450, lng: -53.5400, text: 'Jardim Paraná, Assis Chateaubriand' };

async function newCoupon(body: any) {
  const r = await adm.req('POST', '/api/admin/coupons', body);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.coupon;
}
async function quote(who: ReturnType<typeof actor>) {
  const q = await who.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  return q.data.quotes[0];
}
/** Pede, o mototaxista leva até o fim e o passageiro confirma. */
async function rideToEnd(who: ReturnType<typeof actor>, method: string, code?: string) {
  const q = await quote(who);
  const r = await who.req('POST', '/api/rides', { quote_id: q.id, payment_method: method, ...(code ? { coupon_code: code } : {}) });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const rid = r.data.ride.id;
  if (r.data.ride.status === 'pending_payment') {
    assert.equal((await who.req('POST', `/api/rides/${rid}/payment/test-approve`)).status, 200);
  }
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/accept`)).status, 200);
  const view = (await drv.req('GET', '/api/driver/me')).data?.active_ride;
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/arrived`)).status, 200);
  const codeB = (db.prepare('SELECT boarding_code FROM rides WHERE id = ?').get(rid) as any).boarding_code;
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/start`, { code: codeB })).status, 200);
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/complete`)).status, 200);
  const st = (db.prepare('SELECT status FROM rides WHERE id = ?').get(rid) as any).status;
  if (st === 'awaiting_confirmation') assert.equal((await who.req('POST', `/api/rides/${rid}/confirm`)).status, 200);
  return { rid, created: r.data.ride, driverView: view, quote: q };
}
const ledgerOf = (rid: string) => Object.fromEntries((db.prepare(
  'SELECT kind, SUM(amount_cents) v FROM financial_transactions WHERE ride_id = ? GROUP BY kind').all(rid) as any[]).map(x => [x.kind, x.v]));
const rideRow = (rid: string) => db.prepare('SELECT * FROM rides WHERE id = ?').get(rid) as any;


async function register(who: ReturnType<typeof actor>, name: string, email: string, phone: string) {
  const r = await who.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name, phone, email, password: 'senha12345' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
}
const notif = (userId: string, kind: string) => db.prepare('SELECT * FROM notifications WHERE user_id = ? AND kind = ? ORDER BY created_at DESC').get(userId, kind) as any;

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'ind.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  dbMod.setSetting('night_fare_enabled', '0');
  dbMod.setSetting('commission_pct', '15');
  await adm.req('POST', '/api/auth/login', { email: 'dono-ind@teste.com', password: 'senha-admin-ind-teste' });
  await drv.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: 'Carlos Moto', cpf: '52998224725', phone: '(44) 98888-1111', email: 'carlos@ind.test', password: 'senha12345',
  });
  await drv.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', decl_cat_a_ear: true, address: 'Rua A, 10', moto_plate: 'IND1A11',
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Preta',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  drvId = uid('carlos@ind.test');
  assert.equal((await adm.req('POST', `/api/admin/drivers/${drvId}/review`, { action: 'approve' })).status, 200);
  await drv.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 });
  await drv.req('POST', '/api/driver/online', { online: true });
  await register(ana, 'Ana Souza', 'ana@ind.test', '(44) 90000-3001');
  await register(bia, 'Bia Lima', 'bia@ind.test', '(44) 90000-3002');
  await register(cris, 'Cris Rocha', 'cris@ind.test', '(44) 90000-3001'); // mesmo telefone da Ana
  await register(dani, 'Dani Alves', 'dani@ind.test', '(44) 90000-3004');
});
after(async () => { await close(); });

let anaCode = '';

test('cada passageiro tem um código pessoal fixo', async () => {
  const r = await ana.req('GET', '/api/referral');
  assert.equal(r.status, 200);
  assert.match(r.data.code, /^ANA[A-Z2-9]{3}$/);
  assert.equal(r.data.reward_cents, 1000);
  assert.equal(r.data.friend_cents, 500);
  anaCode = r.data.code;
  assert.equal((await ana.req('GET', '/api/referral')).data.code, anaCode, 'o código não muda');
  assert.equal((await drv.req('GET', '/api/referral')).status, 403, 'só passageiro');
});

test('travas: próprio código, mesmo telefone e código errado', async () => {
  assert.match((await ana.req('POST', '/api/coupons', { code: anaCode })).data.error, /próprio código/);
  assert.match((await cris.req('POST', '/api/coupons', { code: anaCode })).data.error, /mesmo telefone/);
  assert.equal((await bia.req('POST', '/api/coupons', { code: 'NAOEXISTE9' })).status, 404);
});

test('amigo digita o código: indicação registrada e desconto de R$ 5 na conta dele (só ele usa)', async () => {
  const r = await bia.req('POST', '/api/coupons', { code: anaCode.toLowerCase() });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.referral, true);
  assert.match(r.data.message, /Ana/);
  const ref = db.prepare('SELECT * FROM referrals WHERE friend_id = ?').get(uid('bia@ind.test')) as any;
  assert.equal(ref.referrer_id, uid('ana@ind.test'));
  assert.equal(ref.status, 'pendente');
  const mine = (await bia.req('GET', '/api/coupons')).data.coupons;
  const amigo = mine.find((c: any) => c.code.startsWith('AMIGO-'));
  assert.ok(amigo && amigo.usable && amigo.amount_cents === 500);
  // cupom pessoal: outra pessoa não consegue usar
  assert.equal((await dani.req('POST', '/api/coupons', { code: amigo.code })).status, 404);
  // indicada uma vez só
  const again = await bia.req('POST', '/api/coupons', { code: anaCode });
  assert.match(again.data.error, /já foi indicada/);
  // ainda não houve prêmio
  assert.equal((db.prepare(`SELECT COUNT(*) c FROM coupons WHERE owner_user_id = ? AND origin = 'indicacao_premio'`).get(uid('ana@ind.test')) as any).c, 0);
});

test('1ª corrida concluída do amigo: quem indicou ganha corrida grátis até R$ 10 (uma vez)', async () => {
  const mine = (await bia.req('GET', '/api/coupons')).data.coupons;
  const amigo = mine.find((c: any) => c.code.startsWith('AMIGO-'));
  const { rid } = await rideToEnd(bia, 'dinheiro', amigo.code);
  assert.equal(rideRow(rid).discount_cents, 500, 'amigo pagou R$ 5 a menos');
  const ref = db.prepare('SELECT * FROM referrals WHERE friend_id = ?').get(uid('bia@ind.test')) as any;
  assert.equal(ref.status, 'premiada');
  assert.equal(ref.reward_ride_id, rid, 'a prova: a corrida do amigo');
  const premio = (await ana.req('GET', '/api/coupons')).data.coupons.find((c: any) => c.code.startsWith('PREMIO-'));
  assert.ok(premio, 'prêmio na conta de quem indicou');
  assert.equal(premio.kind, 'gratis');
  assert.equal(premio.max_discount_cents, 1000);
  assert.ok(premio.usable);
  assert.ok(notif(uid('ana@ind.test'), 'referral_reward'), 'avisada');
  // a 2ª corrida do amigo não dá outro prêmio
  await rideToEnd(bia, 'dinheiro');
  assert.equal((db.prepare(`SELECT COUNT(*) c FROM coupons WHERE owner_user_id = ? AND origin = 'indicacao_premio'`).get(uid('ana@ind.test')) as any).c, 1);
  // usar o prêmio: grátis até R$ 10 e o mototaxista recebe igual
  const { rid: r2, quote: q } = await rideToEnd(ana, 'dinheiro', premio.code);
  assert.equal(rideRow(r2).discount_cents, Math.min(q.price_cents, 1000));
  const l = ledgerOf(r2);
  const paid = q.price_cents - rideRow(r2).discount_cents;
  assert.equal(l.cobranca, paid);
  assert.equal(paid - (l.divida_comissao || 0) + (l.ajuste_repasse || 0), rideRow(r2).driver_cents, 'mototaxista recebe igual');
  // o prêmio é de uma corrida só
  const q3 = await quote(ana);
  const again = await ana.req('POST', '/api/rides', { quote_id: q3.id, payment_method: 'dinheiro', coupon_code: premio.code });
  assert.equal(again.status, 409);
});

test('quem já andou com a VAIRO não pode ser indicado; programa pausado; limite por mês', async () => {
  const biaCode = (await bia.req('GET', '/api/referral')).data.code;
  assert.match((await ana.req('POST', '/api/coupons', { code: biaCode })).data.error, /ainda não fez corrida/);
  // pausado: sem código e sem novas indicações
  assert.equal((await adm.req('PUT', '/api/admin/referrals/settings', { referral_enabled: false })).status, 200);
  assert.equal((await ana.req('GET', '/api/referral')).data.code, null);
  assert.match((await dani.req('POST', '/api/coupons', { code: anaCode })).data.error, /pausado/);
  await adm.req('PUT', '/api/admin/referrals/settings', { referral_enabled: true, referral_max_month: 1 });
  // Ana já ganhou 1 prêmio neste mês: a indicação da Dani fica pendente
  assert.equal((await dani.req('POST', '/api/coupons', { code: anaCode })).status, 201);
  await rideToEnd(dani, 'dinheiro');
  const ref = db.prepare('SELECT status FROM referrals WHERE friend_id = ?').get(uid('dani@ind.test')) as any;
  assert.equal(ref.status, 'pendente');
  await adm.req('PUT', '/api/admin/referrals/settings', { referral_max_month: 10 });
});

test('central: vê as indicações (prova), ajusta valores e cancela uma indicação', async () => {
  assert.equal((await ana.req('GET', '/api/admin/referrals')).status, 403);
  const d = await adm.req('GET', '/api/admin/referrals');
  assert.equal(d.status, 200);
  assert.equal(d.data.totals.premiada, 1);
  const bi = d.data.referrals.find((r: any) => r.friend_name === 'Bia Lima');
  assert.equal(bi.referrer_name, 'Ana Souza');
  assert.ok(bi.reward_code.startsWith('PREMIO-'));
  assert.equal(bi.reward_used, 1);
  // cupons pessoais não poluem a lista de cupons da central
  const cl = await adm.req('GET', '/api/admin/coupons');
  assert.ok(!cl.data.coupons.some((c: any) => /^(AMIGO|PREMIO)-/.test(c.code)));
  assert.equal((await adm.req('PUT', '/api/admin/referrals/settings', { referral_reward_cents: -5 })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/referrals/settings', { referral_reward_cents: 1500, referral_friend_cents: 0 })).status, 200);
  assert.equal((await ana.req('GET', '/api/referral')).data.reward_cents, 1500);
  const dn = d.data.referrals.find((r: any) => r.friend_name === 'Dani Alves');
  assert.equal((await adm.req('POST', `/api/admin/referrals/${dn.id}/cancel`, { reason: 'teste de fraude' })).status, 200);
  const after = db.prepare('SELECT status, cancel_reason, friend_coupon_id FROM referrals WHERE id = ?').get(dn.id) as any;
  assert.equal(after.status, 'cancelada');
  assert.equal((db.prepare('SELECT active FROM coupons WHERE id = ?').get(after.friend_coupon_id) as any).active, 0);
  assert.ok(db.prepare(`SELECT 1 FROM admin_audit_logs WHERE action = 'indicacao_cancelada'`).get());
});
