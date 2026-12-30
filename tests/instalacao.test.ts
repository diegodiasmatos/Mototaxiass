/**
 * Funil anônimo de instalação e cadastro: eventos do app (só os conhecidos),
 * aparelho/navegador tirados do próprio navegador, limite por IP, resultado
 * do cadastro contado pelo servidor e painel só para a central.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-inst@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-inst-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-instalacao';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-inst-'));

const { start } = await import('../server/index.ts');
const metrics = await import('../server/metrics.ts');

let base = '';
let close: () => Promise<void>;

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const IPHONE_INSTA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 330.0.0';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A145M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const ANDROID_SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-A145M) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36';
const ANDROID_WV = 'Mozilla/5.0 (Linux; Android 13; Moto G; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36';

function actor(ua = ANDROID_CHROME, ip?: string) {
  let cookie = '';
  return {
    async req(method: string, p: string, body?: unknown) {
      const r = await fetch(base + p, {
        method,
        headers: {
          'User-Agent': ua,
          ...(ip ? { 'X-Forwarded-For': ip } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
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

const adm = actor();

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'inst.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  await adm.req('POST', '/api/auth/login', { email: 'dono-inst@teste.com', password: 'senha-admin-inst-teste' });
});
after(async () => { await close(); });

test('aparelho e navegador vêm do próprio navegador', () => {
  assert.equal(metrics.platformOf(IPHONE_SAFARI), 'iphone');
  assert.equal(metrics.browserOf(IPHONE_SAFARI), 'safari');
  assert.equal(metrics.browserOf(IPHONE_INSTA), 'app_embutido');
  assert.equal(metrics.browserOf(IPHONE_CHROME), 'chrome');
  assert.equal(metrics.platformOf(ANDROID_CHROME), 'android');
  assert.equal(metrics.browserOf(ANDROID_CHROME), 'chrome');
  assert.equal(metrics.browserOf(ANDROID_SAMSUNG), 'samsung');
  assert.equal(metrics.browserOf(ANDROID_WV), 'app_embutido');
});

test('o app registra só eventos conhecidos', async () => {
  const a = actor(IPHONE_SAFARI);
  assert.equal((await a.req('POST', '/api/metrics', { event: 'baixar_visita' })).status, 200);
  assert.equal((await a.req('POST', '/api/metrics', { event: 'guia_iphone' })).status, 200);
  assert.equal((await a.req('POST', '/api/metrics', { event: 'qualquer_coisa' })).status, 400);
  assert.equal((await a.req('POST', '/api/metrics', { event: 'cadastro_ok_passageiro' })).status, 400, 'evento do servidor não vem do app');
  await actor(ANDROID_CHROME).req('POST', '/api/metrics', { event: 'baixar_visita' });
  await actor(IPHONE_INSTA).req('POST', '/api/metrics', { event: 'baixar_visita' });
  const f = (await adm.req('GET', '/api/admin/install-funnel?days=7')).data;
  assert.equal(f.totals.baixar_visita, 3);
  assert.equal(f.by_platform.baixar_visita.iphone, 2);
  assert.equal(f.by_platform.baixar_visita.android, 1);
  assert.equal(f.by_browser.baixar_visita.app_embutido, 1);
  assert.equal(f.totals.guia_iphone, 1);
});

test('ninguém infla o painel: limite por IP e evento', async () => {
  const a = actor(IPHONE_SAFARI);
  for (let i = 0; i < 20; i++) await a.req('POST', '/api/metrics', { event: 'app_aberto' });
  const f = (await adm.req('GET', '/api/admin/install-funnel')).data;
  assert.ok(f.totals.app_aberto <= 6, `contou ${f.totals.app_aberto}`);
});

test('cadastro conta sucesso por perfil e erro por motivo (sem dados da pessoa)', async () => {
  const p = actor(IPHONE_SAFARI);
  const base = { accept_terms: true, name: 'Maria Teste', phone: '(44) 99999-0000', password: 'senha12345' };
  assert.equal((await p.req('POST', '/api/auth/register', { ...base, email: 'maria@inst.test', password: '123' })).status, 400);
  assert.equal((await p.req('POST', '/api/auth/register', { ...base, email: 'maria@' })).status, 400);
  assert.equal((await p.req('POST', '/api/auth/register', { ...base, email: 'maria@inst.test', accept_terms: false })).status, 400);
  assert.equal((await p.req('POST', '/api/auth/register', { ...base, email: 'maria@inst.test' })).status, 201);
  assert.equal((await actor(IPHONE_SAFARI).req('POST', '/api/auth/register', { ...base, email: 'maria@inst.test' })).status, 409);
  const d = actor(ANDROID_CHROME);
  assert.equal((await d.req('POST', '/api/auth/register', { ...base, role: 'driver', cpf: '11111111111', email: 'jo@inst.test' })).status, 400);
  assert.equal((await d.req('POST', '/api/auth/register', { ...base, role: 'driver', cpf: '52998224725', email: 'jo@inst.test' })).status, 201);

  const f = (await adm.req('GET', '/api/admin/install-funnel')).data;
  assert.equal(f.totals.cadastro_ok_passageiro, 1);
  assert.equal(f.totals.cadastro_ok_motorista, 1);
  assert.equal(f.by_platform.cadastro_ok_passageiro.iphone, 1);
  assert.equal(f.totals.cadastro_erro_senha_curta, 1);
  assert.equal(f.totals.cadastro_erro_email_invalido, 1);
  assert.equal(f.totals.cadastro_erro_termos, 1);
  assert.equal(f.totals.cadastro_erro_email_existente, 1);
  assert.equal(f.totals.cadastro_erro_cpf_invalido, 1);
  assert.equal(f.accounts.passenger.total, 1);
  assert.equal(f.accounts.driver.total, 1);
  assert.equal(f.approved_drivers, 0);
});

test('o painel do funil é só da central', async () => {
  assert.equal((await actor().req('GET', '/api/admin/install-funnel')).status, 401);
  const p = actor();
  await p.req('POST', '/api/auth/register', { accept_terms: true, name: 'Zé', phone: '44999990001', email: 'ze@inst.test', password: 'senha12345' });
  assert.equal((await p.req('GET', '/api/admin/install-funnel')).status, 403);
});
