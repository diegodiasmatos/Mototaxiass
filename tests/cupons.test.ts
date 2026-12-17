/**
 * Cupons de desconto: cadastro na central (ativar/desativar, regras), cupom
 * na conta do passageiro, aplicação na corrida (dinheiro, Pix e grátis) e a
 * regra combinada: o MOTOTAXISTA RECEBE IGUAL — a VAIRO banca o desconto.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-cupom@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-cupom-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-cupons';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-cupom-'));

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

const adm = actor(), drv = actor(), ana = actor(), bia = actor();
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

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'cupom.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  dbMod.setSetting('night_fare_enabled', '0');
  dbMod.setSetting('commission_pct', '15');
  await adm.req('POST', '/api/auth/login', { email: 'dono-cupom@teste.com', password: 'senha-admin-cupom-teste' });
  await drv.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: 'Carlos Moto', cpf: '52998224725', phone: '(44) 98888-1111', email: 'carlos@cupom.test', password: 'senha12345',
  });
  await drv.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', decl_cat_a_ear: true, address: 'Rua A, 10', moto_plate: 'CUP1A11',
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Preta',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  drvId = uid('carlos@cupom.test');
  assert.equal((await adm.req('POST', `/api/admin/drivers/${drvId}/review`, { action: 'approve' })).status, 200);
  await drv.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 });
  await drv.req('POST', '/api/driver/online', { online: true });
  for (const [who, n, e, ph] of [[ana, 'Ana Cliente', 'ana@cupom.test', '(44) 90000-2001'], [bia, 'Bia Cliente', 'bia@cupom.test', '(44) 90000-2002']] as const) {
    assert.equal((await who.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: n, phone: ph, email: e, password: 'senha12345' })).status, 201);
  }
});
after(async () => { await close(); });

test('central: só administrador cria cupom; validações; duplicado recusado', async () => {
  assert.equal((await ana.req('GET', '/api/admin/coupons')).status, 403);
  assert.equal((await ana.req('POST', '/api/admin/coupons', { code: 'HACK', kind: 'gratis' })).status, 403);
  assert.equal((await adm.req('POST', '/api/admin/coupons', { code: 'a b', kind: 'gratis' })).status, 400);
  assert.equal((await adm.req('POST', '/api/admin/coupons', { code: 'PCT0', kind: 'percentual', percent: 0 })).status, 400);
  assert.equal((await adm.req('POST', '/api/admin/coupons', { code: 'VAL0', kind: 'valor' })).status, 400);
  await newCoupon({ code: 'dez', kind: 'percentual', percent: 10, description: '10% na corrida' });
  const dup = await adm.req('POST', '/api/admin/coupons', { code: 'DEZ', kind: 'gratis' });
  assert.equal(dup.status, 409);
  const list = await adm.req('GET', '/api/admin/coupons');
  assert.equal(list.data.coupons[0].code, 'DEZ', 'código em maiúsculas');
  assert.equal(list.data.coupons[0].state, 'ativo');
  assert.ok(db.prepare(`SELECT 1 FROM admin_audit_logs WHERE action = 'cupom_criado'`).get(), 'auditoria');
});

test('passageiro: adiciona pelo código; código errado e cupom desativado são recusados', async () => {
  assert.equal((await ana.req('POST', '/api/coupons', { code: 'NAOEXISTE' })).status, 404);
  const off = await newCoupon({ code: 'DESLIGADO', kind: 'gratis', active: false });
  assert.match((await ana.req('POST', '/api/coupons', { code: 'desligado' })).data.error, /não está ativo/);
  assert.equal((await adm.req('POST', `/api/admin/coupons/${off.id}/active`, { active: true })).status, 200);
  assert.equal((await ana.req('POST', '/api/coupons', { code: ' desligado ' })).status, 201, 'ativado: aceita');
  const mine = await ana.req('GET', '/api/coupons');
  assert.ok(mine.data.coupons.some((c: any) => c.code === 'DESLIGADO' && c.usable));
  assert.equal((await ana.req('DELETE', `/api/coupons/${off.id}`)).status, 200);
  assert.ok(!(await ana.req('GET', '/api/coupons')).data.coupons.some((c: any) => c.code === 'DESLIGADO'));
  await adm.req('POST', `/api/admin/coupons/${off.id}/active`, { active: false });
});

test('dinheiro com 10%: passageiro paga menos, mototaxista recebe igual (comissão abatida)', async () => {
  const { rid, created, quote: q } = await rideToEnd(ana, 'dinheiro', 'dez');
  const r = rideRow(rid);
  const discount = Math.floor(q.price_cents * 10 / 100);
  assert.equal(r.price_cents, q.price_cents, 'corrida vale o preço cheio');
  assert.equal(r.discount_cents, discount);
  assert.equal(created.price_cents, q.price_cents - discount, 'passageiro vê o valor com desconto');
  assert.equal(created.discount_cents, discount);
  assert.equal(created.coupon_code, 'DEZ');
  const commission = Math.round(q.price_cents * 0.15);
  assert.equal(r.commission_cents, commission, 'comissão sobre o preço cheio');
  assert.equal(r.driver_cents, q.price_cents - commission, 'ganho do mototaxista igual a sem cupom');
  const l = ledgerOf(rid);
  assert.equal(l.cobranca, q.price_cents - discount, 'recebido do passageiro');
  assert.equal(l.divida_comissao, commission - discount, 'deve só a comissão menos o cupom');
  // o mototaxista ficou com (pago − dívida) = ganho cheio
  assert.equal(l.cobranca - l.divida_comissao, r.driver_cents);
  // um uso por pessoa: a segunda vez é recusada, sem gastar a cotação
  const q2 = await quote(ana);
  const again = await ana.req('POST', '/api/rides', { quote_id: q2.id, payment_method: 'dinheiro', coupon_code: 'DEZ' });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'cupom_invalido');
  assert.match(again.data.error, /já usou/);
  assert.equal((db.prepare('SELECT used FROM ride_quotes WHERE id = ?').get(q2.id) as any).used, 0);
});

test('cupom maior que a comissão (R$ 5 em dinheiro): a VAIRO fica devendo a diferença ao mototaxista', async () => {
  await newCoupon({ code: 'CINCO', kind: 'valor', amount_cents: 500 });
  const before = pay.driverBalance(drvId);
  const { rid, quote: q } = await rideToEnd(bia, 'dinheiro', 'CINCO');
  const r = rideRow(rid);
  const commission = r.commission_cents;
  assert.ok(500 > commission, `cenário: cupom (500) maior que a comissão (${commission})`);
  const l = ledgerOf(rid);
  assert.equal(l.cobranca, q.price_cents - 500);
  assert.equal(l.divida_comissao, undefined, 'sem dívida');
  assert.equal(l.ajuste_repasse, 500 - commission, 'crédito ao mototaxista');
  const after = pay.driverBalance(drvId);
  assert.equal(after.earned_cents - before.earned_cents, 500 - commission);
  assert.equal(l.cobranca + l.ajuste_repasse, r.driver_cents, 'total do mototaxista = ganho cheio');
});

test('corrida grátis: vira dinheiro com R$ 0 a receber; a VAIRO paga o ganho inteiro do mototaxista', async () => {
  const c = await newCoupon({ code: 'GRATIS1', kind: 'gratis', first_ride_only: false, max_uses: 1 });
  await ana.req('POST', '/api/coupons', { code: 'GRATIS1' });
  const before = pay.driverBalance(drvId);
  const q = await quote(ana);
  const r = await ana.req('POST', '/api/rides', { quote_id: q.id, payment_method: 'pix', coupon_code: 'gratis1' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.ride.price_cents, 0);
  assert.equal(r.data.ride.status, 'requested', 'sem Pix a pagar: vai direto para os mototaxistas');
  assert.equal(r.data.ride.payment_method, 'dinheiro');
  const rid = r.data.ride.id;
  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/accept`)).status, 200);
  const dv = (await drv.req('GET', '/api/driver/me')).data.active_ride;
  assert.equal(dv.collect_cash_cents, 0, 'mototaxista não cobra nada');
  assert.equal(dv.discount_cents, q.price_cents);
  await drv.req('POST', `/api/driver/rides/${rid}/arrived`);
  await drv.req('POST', `/api/driver/rides/${rid}/start`, { code: rideRow(rid).boarding_code });
  await drv.req('POST', `/api/driver/rides/${rid}/complete`);
  if (rideRow(rid).status === 'awaiting_confirmation') await ana.req('POST', `/api/rides/${rid}/confirm`);
  const l = ledgerOf(rid);
  assert.equal(l.cobranca, 0);
  assert.equal(l.ajuste_repasse, rideRow(rid).driver_cents, 'crédito = ganho cheio');
  assert.equal(pay.driverBalance(drvId).earned_cents - before.earned_cents, rideRow(rid).driver_cents);
  // esgotado (limite total 1)
  await bia.req('POST', '/api/coupons', { code: 'GRATIS1' }).then(x => assert.match(x.data.error, /esgotou/));
  const view = (await adm.req('GET', '/api/admin/coupons')).data.coupons.find((x: any) => x.id === c.id);
  assert.equal(view.state, 'esgotado');
  assert.equal(view.uses_completed, 1);
  assert.equal(view.discount_completed_cents, q.price_cents);
});

test('Pix com 50% (teto R$ 3): cobra o valor com desconto e o repasse ao mototaxista é cheio', async () => {
  await newCoupon({ code: 'METADE', kind: 'percentual', percent: 50, max_discount_cents: 300 });
  const { rid, quote: q } = await rideToEnd(bia, 'pix', 'METADE');
  const r = rideRow(rid);
  assert.equal(r.discount_cents, Math.min(300, Math.floor(q.price_cents / 2)), 'respeita o teto');
  const p = pay.getPaymentByRide(rid)!;
  assert.equal(p.amount_cents, q.price_cents - r.discount_cents, 'Pix do valor com desconto');
  const l = ledgerOf(rid);
  assert.equal(l.cobranca, q.price_cents - r.discount_cents);
  assert.equal(l.repasse_devido, r.driver_cents, 'repasse cheio');
  assert.equal(l.comissao, r.commission_cents);
});

test('corrida cancelada devolve o cupom; desativado, expirado e "só 1ª corrida" não valem', async () => {
  await newCoupon({ code: 'VOLTA', kind: 'valor', amount_cents: 100 });
  const q = await quote(bia);
  const r = await bia.req('POST', '/api/rides', { quote_id: q.id, payment_method: 'dinheiro', coupon_code: 'VOLTA' });
  assert.equal(r.status, 201);
  assert.equal((await bia.req('POST', `/api/rides/${r.data.ride.id}/cancel`, { reason: 'teste' })).status, 200);
  const q2 = await quote(bia);
  const r2 = await bia.req('POST', '/api/rides', { quote_id: q2.id, payment_method: 'dinheiro', coupon_code: 'VOLTA' });
  assert.equal(r2.status, 201, 'cancelada não conta como uso');
  await bia.req('POST', `/api/rides/${r2.data.ride.id}/cancel`, { reason: 'teste' });

  const exp = await newCoupon({ code: 'VELHO', kind: 'gratis', ends_at: Date.now() - 1000, starts_at: Date.now() - 86400_000 });
  assert.match((await bia.req('POST', '/api/coupons', { code: 'VELHO' })).data.error, /expirou/);
  const prim = await newCoupon({ code: 'PRIMEIRA', kind: 'gratis', first_ride_only: true });
  assert.match((await bia.req('POST', '/api/coupons', { code: 'PRIMEIRA' })).data.error, /primeira corrida/);
  const min = await newCoupon({ code: 'CARO', kind: 'valor', amount_cents: 100, min_price_cents: 999_00 });
  const q3 = await quote(bia);
  const r3 = await bia.req('POST', '/api/rides', { quote_id: q3.id, payment_method: 'dinheiro', coupon_code: 'CARO' });
  assert.equal(r3.status, 409);
  assert.match(r3.data.error, /a partir de/);
  void exp; void prim; void min;

  // editar: o código de um cupom já usado não muda
  const dez = (await adm.req('GET', '/api/admin/coupons')).data.coupons.find((c: any) => c.code === 'DEZ');
  assert.equal((await adm.req('PUT', `/api/admin/coupons/${dez.id}`, { code: 'DEZNOVO' })).status, 409);
  const ok = await adm.req('PUT', `/api/admin/coupons/${dez.id}`, { percent: 20, description: 'agora 20%' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.coupon.percent, 20);
  const uses = await adm.req('GET', `/api/admin/coupons/${dez.id}/uses`);
  assert.equal(uses.data.uses.length, 1);
  assert.equal(uses.data.uses[0].passenger_name, 'Ana Cliente');
});

test('cupom "só na primeira corrida" vale na primeira corrida e não na segunda', async () => {
  await newCoupon({ code: 'ESTREIA', kind: 'percentual', percent: 20, first_ride_only: true });
  const nova = actor();
  assert.equal((await nova.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Cris Nova',
    phone: '(44) 90000-2003', email: 'cris@cupom.test', password: 'senha12345' })).status, 201);
  assert.equal((await nova.req('POST', '/api/coupons', { code: 'ESTREIA' })).status, 201);
  const { rid } = await rideToEnd(nova, 'dinheiro', 'ESTREIA');
  assert.ok(rideRow(rid).discount_cents > 0, 'desconto aplicado na 1ª corrida');
  const q = await quote(nova);
  const again = await nova.req('POST', '/api/rides', { quote_id: q.id, payment_method: 'dinheiro', coupon_code: 'ESTREIA' });
  assert.equal(again.status, 409);
  assert.match(again.data.error, /primeira corrida|já usou/);
});
