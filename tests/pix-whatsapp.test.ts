/**
 * Pix de quem pede pelo WhatsApp: a conta criada pelo robô não tem e-mail
 * de verdade ("…@whatsapp.vairo.invalid") e o Mercado Pago recusava com
 * "payer.email must be a valid email". A cobrança usa o e-mail de contato
 * da empresa (ou o da central). Mercado Pago simulado aqui — nada real.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'central-pix@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-pix-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-pix-wa';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-pixwa-'));
process.env.MP_ACCESS_TOKEN = 'TEST-token-falso';
process.env.MP_PUBLIC_KEY = 'TEST-chave-publica-falsa';

// Mercado Pago falso: como o de verdade, recusa e-mail inválido
const realFetch = globalThis.fetch;
const mpBodies: any[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (url.includes('api.mercadopago.com/v1/payments') && init?.method === 'POST') {
    const body = JSON.parse(init.body);
    mpBodies.push(body);
    const ok = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(body.payer?.email || '') && !/\.invalid$/i.test(body.payer.email);
    if (!ok) return new Response(JSON.stringify({ message: 'payer.email must be a valid email', status: 400 }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ id: 123456 + mpBodies.length, status: 'pending', status_detail: 'pending_waiting_transfer',
      point_of_interaction: { transaction_data: { qr_code: '00020126PIXFALSO', qr_code_base64: 'iVBORw0KGgo=' } } }),
    { status: 201, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const pay = await import('../server/payments.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

let base = '', close: () => Promise<void>, cookie = '';
async function adm(method: string, p: string, body?: unknown) {
  const r = await realFetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined });
  const m = /amt_session=[^;]+/.exec(r.headers.get('set-cookie') || ''); if (m) cookie = m[0];
  let data: any = {}; try { data = await r.json(); } catch { }
  return { status: r.status, data };
}
async function sim(phone: string, msg: any) {
  const r = await adm('POST', '/api/admin/whatsapp/simulate', { phone, ...msg });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return (db.prepare(`SELECT * FROM wa_messages WHERE phone = ? AND direction = 'out' ORDER BY at, rowid`).all('sim55' + phone) as any[]);
}

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'pixwa.db') });
  base = `http://127.0.0.1:${s.port}`; close = s.close;
  dbMod.setSetting('night_fare_enabled', '0');
  await adm('POST', '/api/auth/login', { email: 'central-pix@teste.com', password: 'senha-admin-pix-teste' });
});
after(async () => { globalThis.fetch = realFetch; await close(); });

test('e-mail do pagador: o do cliente quando é real; senão o contato da empresa; senão o da central', () => {
  assert.equal(pay.payerEmailFor('maria@gmail.com'), 'maria@gmail.com');
  assert.equal(pay.payerEmailFor('wa-5544999990000@whatsapp.vairo.invalid'), 'central-pix@teste.com');
  assert.equal(pay.payerEmailFor(''), 'central-pix@teste.com');
  dbMod.setSetting('company_contact', 'WhatsApp (44) 9999-0000 · contato@vairo.com.br');
  assert.equal(pay.payerEmailFor('wa-1@whatsapp.vairo.invalid'), 'contato@vairo.com.br');
  dbMod.setSetting('company_contact', '');
});

test('Pix pelo WhatsApp: a cobrança sai no Mercado Pago e o cliente recebe o QR Code', async () => {
  const phone = '44911119999';
  await sim(phone, { text: 'oi', name: 'Joana Pix' });
  await sim(phone, { text: 'Joana' });
  await sim(phone, { lat: -24.4156, lng: -53.5216, address: 'Praça Central' });
  let out = await sim(phone, { lat: -24.4060, lng: -53.5150, address: 'Rodoviária' });
  const cat = out.flatMap((m: any) => JSON.parse(m.payload || '{}').buttons?.buttons || []).filter((b: any) => b.id.startsWith('cat:')).at(-1);
  await sim(phone, { button_id: cat.id, button_title: cat.title });
  out = await sim(phone, { button_id: 'pay:pix', button_title: 'Pix' });
  const last = out.slice(-5).map((m: any) => m.body).join('\n');
  assert.doesNotMatch(last, /payer\.email/, 'sem o erro do provedor');
  assert.match(last, /Pague .* no Pix/);
  assert.match(last, /00020126PIXFALSO/, 'Pix copia e cola enviado');
  const sent = mpBodies.at(-1);
  assert.equal(sent.payer.email, 'central-pix@teste.com');
  assert.equal(sent.payment_method_id, 'pix');
  const ride = db.prepare(`SELECT r.* FROM rides r JOIN wa_contacts c ON c.user_id = r.passenger_id WHERE c.phone = ?`).get('sim55' + phone) as any;
  assert.equal(ride.status, 'pending_payment');
});
