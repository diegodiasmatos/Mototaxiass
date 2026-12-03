/**
 * Pagamento x cotação: com o Mercado Pago configurado, o cartão fica fora até
 * existir o formulário seguro; se a cobrança falhar, a cotação volta a valer.
 * Nenhuma chamada real ao Mercado Pago: as respostas são simuladas aqui.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-pag@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-pag-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-pagamento';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-pag-'));
process.env.MP_ACCESS_TOKEN = 'TEST-token-falso';
process.env.MP_PUBLIC_KEY = 'TEST-chave-publica-falsa';

// o Mercado Pago "fora do ar": qualquer chamada a ele devolve erro
const realFetch = globalThis.fetch;
let mpCalls = 0;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (url.includes('mercadopago.com')) {
    mpCalls++;
    return new Response(JSON.stringify({ message: 'internal_error' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

let base = '', close: () => Promise<void>, cookie = '';
async function req(method: string, p: string, body?: unknown) {
  const r = await realFetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const m = /amt_session=[^;]+/.exec(r.headers.get('set-cookie') || ''); if (m) cookie = m[0];
  let data: any = {}; try { data = await r.json(); } catch { }
  return { status: r.status, data };
}
const ORIGIN = { lat: -24.4156, lng: -53.5216, text: 'Centro, Assis Chateaubriand' };
const DEST = { lat: -24.4450, lng: -53.5400, text: 'Jardim Paraná, Assis Chateaubriand' };
const used = (id: string) => (db.prepare('SELECT used FROM ride_quotes WHERE id = ?').get(id) as any).used;

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'pag.db') });
  base = `http://127.0.0.1:${s.port}`; close = s.close;
  dbMod.db.prepare(`UPDATE app_settings SET value = '0' WHERE key = 'night_fare_enabled'`).run();
  await req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Paula Pagamento',
    phone: '(44) 90000-7171', email: 'paula@pag.test', password: 'senha12345' });
});
after(async () => { globalThis.fetch = realFetch; await close(); });

test('com o Mercado Pago, o cartão aparece como "em breve" e não é aceito', async () => {
  const q = await req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  assert.equal(q.status, 200, JSON.stringify(q.data));
  const card = q.data.payment_methods.find((m: any) => m.method === 'cartao');
  assert.equal(card.enabled, false);
  assert.match(card.note, /em breve/);
  const r = await req('POST', '/api/rides', { quote_id: q.data.quotes[0].id, payment_method: 'cartao' });
  assert.equal(r.status, 400);
  assert.equal(used(q.data.quotes[0].id), 0, 'a cotação continua valendo');
});

test('cobrança que falha devolve a cotação; o passageiro paga de outro jeito sem recalcular', async () => {
  const q = await req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  const qid = q.data.quotes[0].id;
  const before = mpCalls;
  const pix = await req('POST', '/api/rides', { quote_id: qid, payment_method: 'pix' });
  assert.ok(pix.status >= 400, JSON.stringify(pix.data));
  assert.ok(mpCalls > before, 'tentou abrir a cobrança no Mercado Pago');
  assert.equal(used(qid), 0, 'a cotação voltou a valer');
  const canc = db.prepare(`SELECT status, cancelled_by FROM rides WHERE quote_id = ?`).get(qid) as any;
  assert.deepEqual({ ...canc }, { status: 'cancelled', cancelled_by: 'sistema' });
  // mesma cotação, agora em dinheiro: funciona (antes dava "Esta cotação já foi utilizada")
  const cash = await req('POST', '/api/rides', { quote_id: qid, payment_method: 'dinheiro' });
  assert.equal(cash.status, 201, JSON.stringify(cash.data));
  assert.equal(used(qid), 1);
  // e não dá para usar de novo
  await req('POST', `/api/rides/${cash.data.ride.id}/cancel`, { reason: 'teste' });
  assert.equal((await req('POST', '/api/rides', { quote_id: qid, payment_method: 'dinheiro' })).status, 409);
});
