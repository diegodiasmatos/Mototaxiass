/**
 * Testes ponta a ponta do Assis MotoTáxi.
 * Sobe o servidor real em porta aleatória com banco temporário e GEO_OFFLINE=1
 * (sem depender de internet) e percorre os fluxos de passageiro, mototaxista,
 * administrador e as regras de segurança.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-teste-123';
process.env.SESSION_SECRET = 'segredo-de-teste';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-test-'));

const { start } = await import('../server/index.ts');
const { computePriceCents, splitCommission } = await import('../server/fares.ts');

let base = '';
let close: () => Promise<void>;

/** jar de cookies por ator */
function actor() {
  let cookie = '';
  return {
    async req(method: string, p: string, body?: unknown) {
      const r = await fetch(base + p, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const setc = r.headers.getSetCookie?.() ?? [];
      for (const c of setc) {
        const m = /^amt_session=([^;]*)/.exec(c);
        if (m) cookie = m[1] ? `amt_session=${m[1]}` : '';
      }
      let data: any = {};
      try { data = await r.json(); } catch { }
      return { status: r.status, data };
    },
  };
}

const fakeDoc = (kind = 'jpeg') =>
  `data:image/${kind};base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;

// pontos dentro de Assis Chateaubriand
const ORIGIN = { lat: -24.4156, lng: -53.5216, text: 'Centro, Assis Chateaubriand' };
const DEST = { lat: -24.4450, lng: -53.5400, text: 'Jardim Paraná, Assis Chateaubriand' };

const passenger = actor();
const passenger2 = actor();
const driver = actor();
const driver2 = actor();
const admin = actor();

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'test.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  // estes testes conferem a tarifa NORMAL: a noturna (por horário) é testada em tarifa-noturna.test.ts
  (await import('../server/db.ts')).setSetting('night_fare_enabled', '0');
  // estes testes conferem a área por RAIO da cidade; o modo "Paraná inteiro" é testado em api.test.ts
  (await import('../server/db.ts')).setSetting('coverage_mode', 'raio');
});
after(async () => { await close(); });

/* ================= unidade: tarifas ================= */

test('cálculo de tarifa: exemplos da especificação', () => {
  const eco = { category: 'economica', label: '', base_cents: 550, included_m: 2000, per_km_cents: 200 };
  const pri = { category: 'prioridade', label: '', base_cents: 650, included_m: 2000, per_km_cents: 300 };
  assert.equal(computePriceCents(eco, 5000), 1150);  // R$ 5,50 + 3 × R$ 2,00
  assert.equal(computePriceCents(pri, 5000), 1550);  // R$ 6,50 + 3 × R$ 3,00
  assert.equal(computePriceCents(eco, 1500), 550);   // dentro da base
  assert.equal(computePriceCents(eco, 2500), 650);   // proporcional: +0,5 km × 2,00
});

test('divisão de comissão 15/85 em centavos inteiros', () => {
  const s = splitCommission(2000, 15);
  assert.equal(s.commission_cents, 300);
  assert.equal(s.driver_cents, 1700);
  assert.equal(s.commission_cents + s.driver_cents, 2000);
});

/* ================= autenticação ================= */

test('cadastro e login do passageiro', async () => {
  const r = await passenger.req('POST', '/api/auth/register', {
    role: 'passenger', accept_terms: true, name: 'Maria Silva', phone: '(44) 99999-0001',
    email: 'maria@teste.com', password: 'senha12345',
  });
  assert.equal(r.status, 201);
  const me = await passenger.req('GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'passenger');
});

test('senha curta e e-mail inválido são rejeitados', async () => {
  const a = actor();
  assert.equal((await a.req('POST', '/api/auth/register',
    { role: 'passenger', accept_terms: true, name: 'X', phone: '1', email: 'x@x.com', password: '123' })).status, 400);
  assert.equal((await a.req('POST', '/api/auth/register',
    { role: 'passenger', accept_terms: true, name: 'X', phone: '1', email: 'nao-email', password: 'senha12345' })).status, 400);
});

test('login admin via credenciais de bootstrap', async () => {
  const r = await admin.req('POST', '/api/auth/login',
    { email: 'dono@teste.com', password: 'senha-admin-teste-123' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'admin');
});

test('rota admin recusa não-admin', async () => {
  assert.equal((await passenger.req('GET', '/api/admin/dashboard')).status, 403);
  assert.equal((await actor().req('GET', '/api/admin/dashboard')).status, 401);
});

/* ================= cotações ================= */

let quoteEco: any, quotePri: any;

test('cotação calcula as duas categorias no servidor', async () => {
  const r = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  assert.equal(r.status, 200);
  assert.equal(r.data.quotes.length, 2);
  quoteEco = r.data.quotes.find((q: any) => q.category === 'economica');
  quotePri = r.data.quotes.find((q: any) => q.category === 'prioridade');
  // preço bate com a fórmula aplicada à distância retornada
  const d = quoteEco.distance_m;
  assert.equal(quoteEco.price_cents, 550 + Math.round(Math.max(0, d - 2000) * 200 / 1000));
  assert.equal(quotePri.price_cents, 650 + Math.round(Math.max(0, d - 2000) * 300 / 1000));
  assert.ok(quotePri.price_cents > quoteEco.price_cents);
});

test('fora da área de cobertura é recusado', async () => {
  const r = await passenger.req('POST', '/api/quotes', {
    origin: ORIGIN, dest: { lat: -25.5, lng: -54.5, text: 'Foz do Iguaçu' },
  });
  assert.equal(r.status, 422);
});

test('área de atendimento "Paraná inteiro": aceita outras cidades do PR, recusa fora do estado', async () => {
  const { setSetting } = await import('../server/db.ts');
  const { inParana } = await import('../server/geo.ts');
  // padrão do app publicado é o Paraná inteiro
  const dbm = await import('../server/db.ts');
  dbm.db.prepare(`DELETE FROM app_settings WHERE key = 'coverage_mode'`).run();
  assert.equal(dbm.getSetting('coverage_mode'), 'estado');
  try {
    // Assis → Cascavel (outra cidade do PR): cota normalmente
    const ok = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: { lat: -24.9555, lng: -53.4552, text: 'Cascavel' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    // Paraguai: recusado
    const py = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: { lat: -25.5097, lng: -54.6111, text: 'Ciudad del Este' } });
    assert.equal(py.status, 422);
    assert.match(py.data.error, /Paraná/);
    // embarque fora do estado (São Paulo): recusado
    const sp = await passenger.req('POST', '/api/quotes', { origin: { lat: -23.55, lng: -46.63, text: 'São Paulo' }, dest: ORIGIN });
    assert.equal(sp.status, 422);
    const rev = await passenger.req('GET', '/api/geo/reverse?lat=-25.4284&lng=-49.2733');
    assert.equal(rev.data.in_coverage, true, 'Curitiba dentro');
    for (const [la, ln, exp, n] of [
      [-25.5205, -48.5095, true, 'Paranaguá'], [-25.565, -48.315, true, 'Ilha do Mel'], [-25.5163, -54.5854, true, 'Foz do Iguaçu'],
      [-23.3045, -51.1696, true, 'Londrina'], [-24.0806, -54.2566, true, 'Guaíra'], [-26.2273, -51.0873, true, 'União da Vitória'],
      [-25.5991, -54.5736, false, 'Puerto Iguazú'], [-22.9797, -49.8697, false, 'Ourinhos'], [-26.3045, -48.8487, false, 'Joinville'],
      [-23.9381, -54.281, false, 'Mundo Novo'], [-25.0144, -47.9341, false, 'Cananéia'],
    ] as [number, number, boolean, string][]) assert.equal(inParana(la, ln), exp, n);
  } finally { setSetting('coverage_mode', 'raio'); }
});

/* ================= cadastro do mototaxista ================= */

test('fluxo de cadastro do mototaxista até aprovação', async () => {
  assert.equal((await driver.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: 'João Pereira', cpf: '529.982.247-25',
    phone: '(44) 98888-0001', email: 'joao@teste.com', password: 'senha12345',
  })).status, 201);

  // não pode ficar online sem cadastro aprovado
  assert.equal((await driver.req('POST', '/api/driver/online', { online: true })).status, 403);

  // documentos incompletos → recusado
  assert.equal((await driver.req('POST', '/api/driver/apply', {
    birth_date: '1990-05-10', cnh_expiry: '2031-01-01', cnh_first_date: '2012-05-10', decl_cat_a_ear: true, address: 'Rua A, 100', moto_plate: 'ABC-1D23',
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Vermelha',
    documents: { cnh: fakeDoc() },
  })).status, 400);

  const apply = await driver.req('POST', '/api/driver/apply', {
    birth_date: '1990-05-10', cnh_expiry: '2031-01-01', cnh_first_date: '2012-05-10', decl_cat_a_ear: true, address: 'Rua A, 100', moto_plate: 'ABC-1D23',
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Vermelha',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  assert.equal(apply.status, 201);
  assert.equal(apply.data.status, 'pending');

  // ainda pendente → continua sem poder ficar online
  assert.equal((await driver.req('POST', '/api/driver/online', { online: true })).status, 403);

  // admin vê o pendente com documentos em link assinado
  const list = await admin.req('GET', '/api/admin/drivers?status=pending');
  assert.equal(list.data.drivers.length, 1);
  const driverId = list.data.drivers[0].user_id;
  const detail = await admin.req('GET', `/api/admin/drivers/${driverId}`);
  assert.equal(detail.data.documents.length, 3);
  const docUrl: string = detail.data.documents[0].url;
  assert.match(docUrl, /^\/files\/doc\/.+\?e=\d+&s=/);

  // link assinado funciona; assinatura adulterada falha
  assert.equal((await fetch(base + docUrl)).status, 200);
  assert.equal((await fetch(base + docUrl.replace(/s=.{6}/, 's=zzzzzz'))).status, 403);
  // acesso sem assinatura falha
  assert.equal((await fetch(base + docUrl.split('?')[0])).status, 403);

  // reprovar exige motivo
  assert.equal((await admin.req('POST', `/api/admin/drivers/${driverId}/review`,
    { action: 'reject' })).status, 400);

  // aprovar
  const ok = await admin.req('POST', `/api/admin/drivers/${driverId}/review`, { action: 'approve' });
  assert.equal(ok.status, 200);

  // agora pode ficar online (com localização)
  assert.equal((await driver.req('POST', '/api/driver/online', { online: true })).status, 200);
  assert.equal((await driver.req('POST', '/api/driver/location',
    { lat: -24.4160, lng: -53.5220 })).status, 200);

  const stats = await passenger.req('GET', '/api/public/stats');
  assert.equal(stats.data.online_drivers, 1);
});

/* ================= corrida completa ================= */

let rideId = '';

test('corrida: solicitação, aceite atômico, fluxo até conclusão', async () => {
  // segundo mototaxista aprovado e online (para o teste de aceite simultâneo)
  await driver2.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: 'Carlos Souza', cpf: '111.444.777-35',
    phone: '(44) 97777-0002', email: 'carlos@teste.com', password: 'senha12345',
  });
  await driver2.req('POST', '/api/driver/apply', {
    birth_date: '1985-01-20', cnh_expiry: '2031-01-01', cnh_first_date: '2012-05-10', decl_cat_a_ear: true, address: 'Rua B, 200', moto_plate: 'XYZ-9A87',
    moto_brand: 'Yamaha', moto_model: 'Factor 150', moto_year: '2021', moto_color: 'Preta',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  const pend = await admin.req('GET', '/api/admin/drivers?status=pending');
  await admin.req('POST', `/api/admin/drivers/${pend.data.drivers[0].user_id}/review`, { action: 'approve' });
  await driver2.req('POST', '/api/driver/online', { online: true });
  await driver2.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210 });

  // nova cotação (a anterior pode ter sido usada) e solicitação
  const q = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  const eco = q.data.quotes.find((x: any) => x.category === 'economica');
  const create = await passenger.req('POST', '/api/rides', { quote_id: eco.id, payment_method: 'pix' });
  assert.equal(create.status, 201);
  rideId = create.data.ride.id;

  // V2: Pix nasce aguardando pagamento e NÃO vai para os mototaxistas ainda
  assert.equal(create.data.ride.status, 'pending_payment');
  assert.equal(create.data.notified_drivers, 0);
  assert.equal(create.data.ride.payment.test_mode, true);
  assert.equal((await driver.req('GET', '/api/driver/offers')).data.offers.length, 0);

  // só após a confirmação do pagamento a corrida é despachada
  const approve = await passenger.req('POST', `/api/rides/${rideId}/payment/test-approve`);
  assert.equal(approve.status, 200);
  assert.equal(approve.data.notified_drivers, 2);
  assert.equal((await passenger.req('GET', '/api/rides/active')).data.ride.status, 'requested');

  // cotação não pode ser reutilizada
  assert.equal((await passenger.req('POST', '/api/rides', { quote_id: eco.id, payment_method: 'pix' })).status, 409);
  // nem segunda corrida simultânea com outra cotação
  const q2 = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  assert.equal((await passenger.req('POST', '/api/rides',
    { quote_id: q2.data.quotes[0].id, payment_method: 'pix' })).status, 409);

  // oferta aparece para os motoristas
  const offers = await driver.req('GET', '/api/driver/offers');
  assert.ok(offers.data.offers.some((o: any) => o.id === rideId));

  // ACEITE SIMULTÂNEO: os dois tentam, só um consegue
  const [a1, a2] = await Promise.all([
    driver.req('POST', `/api/driver/rides/${rideId}/accept`),
    driver2.req('POST', `/api/driver/rides/${rideId}/accept`),
  ]);
  const statuses = [a1.status, a2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const winner = a1.status === 200 ? driver : driver2;
  const loser = a1.status === 200 ? driver2 : driver;

  // perdedor não controla a corrida de terceiro
  assert.equal((await loser.req('POST', `/api/driver/rides/${rideId}/start`)).status, 403);

  // passageiro vê o cartão do mototaxista
  const act = await passenger.req('GET', '/api/rides/active');
  assert.equal(act.data.ride.status, 'accepted');
  assert.ok(act.data.ride.driver.name);
  assert.ok(act.data.ride.driver.moto.plate);

  // chat funciona entre participantes e é bloqueado para terceiros
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/messages`, { body: 'Estou de blusa azul' })).status, 201);
  assert.equal((await winner.req('GET', `/api/rides/${rideId}/messages`)).data.messages.length, 1);
  await passenger2.req('POST', '/api/auth/register', {
    role: 'passenger', accept_terms: true, name: 'Ana Souza', phone: '(44) 90000-0003',
    email: 'ana@teste.com', password: 'senha12345',
  });
  assert.equal((await passenger2.req('GET', `/api/rides/${rideId}`)).status, 403);
  assert.equal((await passenger2.req('GET', `/api/rides/${rideId}/messages`)).status, 403);

  // fluxo: cheguei → iniciar → declarar conclusão → confirmação do passageiro
  assert.equal((await winner.req('POST', `/api/driver/rides/${rideId}/arrived`)).status, 200);
  // concluir antes de iniciar é inválido
  assert.equal((await winner.req('POST', `/api/driver/rides/${rideId}/complete`)).status, 409);
  // embarque: o código só aparece para o passageiro
  const code = (await passenger.req('GET', `/api/rides/${rideId}`)).data.ride.boarding_code;
  assert.match(code, /^\d{4}$/);
  assert.equal((await winner.req('GET', '/api/driver/me')).data.active_ride?.boarding_code, undefined);
  assert.equal((await winner.req('POST', `/api/driver/rides/${rideId}/start`, { code })).status, 200);
  // passageiro não cancela corrida em andamento
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/cancel`, {})).status, 409);

  const declared = await winner.req('POST', `/api/driver/rides/${rideId}/complete`);
  assert.equal(declared.status, 200);
  // V2: o mototaxista NÃO conclui sozinho
  assert.equal(declared.data.ride.status, 'awaiting_confirmation');
  assert.ok(declared.data.auto_confirm_at > declared.data.server_time);

  const waiting = await passenger.req('GET', '/api/rides/active');
  assert.equal(waiting.data.ride.status, 'awaiting_confirmation');

  // o passageiro confirma e a corrida fecha na hora
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/confirm`)).status, 200);
  const done = await passenger.req('GET', `/api/rides/${rideId}`);
  assert.equal(done.data.ride.status, 'completed');
  assert.equal(done.data.ride.confirmed_by, 'passenger');
  // confirmar de novo é inofensivo (sem pagamento duplicado)
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/confirm`)).data.already, true);

  // financeiro: comissão 15% consistente e pagamento capturado
  const adminRide = await admin.req('GET', `/api/admin/rides/${rideId}`);
  const price = adminRide.data.ride.price_cents;
  assert.equal(adminRide.data.ride.commission_cents, Math.round(price * 0.15));
  assert.equal(adminRide.data.ride.driver_cents, price - Math.round(price * 0.15));
  assert.equal(adminRide.data.payment.status, 'pago');

  const earn = await winner.req('GET', '/api/driver/earnings');
  assert.equal(earn.data.day.rides, 1);
  assert.equal(earn.data.day.net, adminRide.data.ride.driver_cents);
  // Pix: valor entra como "a receber" da plataforma, sem dívida de comissão
  assert.equal(earn.data.balance.pending_cents, adminRide.data.ride.driver_cents);
  assert.equal(earn.data.balance.debt_cents, 0);

  // avaliação detalhada: ok uma vez, duplicada falha
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/rate`, {
    stars: 5, comment: 'Ótimo!', atendimento: 5, pontualidade: 4, educacao: 5, seguranca: 5,
  })).status, 201);
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/rate`, { stars: 1 })).status, 409);
  const rt = await winner.req('GET', '/api/driver/ratings');
  assert.equal(rt.data.averages.total, 1);
  assert.equal(rt.data.averages.pontualidade, 4);
  // corrida concluída não pode ser cancelada
  assert.equal((await passenger.req('POST', `/api/rides/${rideId}/cancel`, {})).status, 409);
});

test('cancelamento pelo passageiro e desistência do mototaxista (re-despacho)', async () => {
  // corrida 2: passageiro cancela em requested
  let q = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  let r = await passenger.req('POST', '/api/rides',
    { quote_id: q.data.quotes[0].id, payment_method: 'dinheiro' });
  assert.equal((await passenger.req('POST', `/api/rides/${r.data.ride.id}/cancel`,
    { reason: 'mudei de ideia' })).status, 200);
  const got = await passenger.req('GET', `/api/rides/${r.data.ride.id}`);
  assert.equal(got.data.ride.status, 'cancelled');
  assert.equal(got.data.ride.cancelled_by, 'passenger');

  // corrida 3: motorista aceita e desiste → volta para a fila
  q = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  r = await passenger.req('POST', '/api/rides',
    { quote_id: q.data.quotes[0].id, payment_method: 'dinheiro' });
  const rid = r.data.ride.id;
  assert.equal((await driver.req('POST', `/api/driver/rides/${rid}/accept`)).status, 200);
  const giveUp = await driver.req('POST', `/api/driver/rides/${rid}/cancel`, { reason: 'pneu furou' });
  assert.equal(giveUp.status, 200);
  assert.equal(giveUp.data.redispatched, true);
  const back = await passenger.req('GET', '/api/rides/active');
  assert.equal(back.data.ride.status, 'requested');
  // outro motorista pode aceitar
  assert.equal((await driver2.req('POST', `/api/driver/rides/${rid}/accept`)).status, 200);
  // limpar: cancelar
  await driver2.req('POST', `/api/driver/rides/${rid}/cancel`, { reason: 'teste' });
  const after2 = await passenger.req('GET', '/api/rides/active');
  if (after2.data.ride) await passenger.req('POST', `/api/rides/${after2.data.ride.id}/cancel`, {});
});

/* ================= administração ================= */

test('alterar tarifas/comissão não muda corridas antigas', async () => {
  const before = await admin.req('GET', `/api/admin/rides/${rideId}`);
  const oldCommission = before.data.ride.commission_cents;

  const upd = await admin.req('PUT', '/api/admin/settings', {
    settings: { commission_pct: '20' },
    fares: [{ category: 'economica', base_cents: 700, included_m: 2000, per_km_cents: 250 }],
  });
  assert.equal(upd.status, 200);

  // corrida antiga preservada
  const afterRide = await admin.req('GET', `/api/admin/rides/${rideId}`);
  assert.equal(afterRide.data.ride.commission_cents, oldCommission);
  assert.equal(afterRide.data.ride.commission_pct, 15);

  // nova cotação usa a tarifa nova
  const q = await passenger.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  const eco = q.data.quotes.find((x: any) => x.category === 'economica');
  assert.equal(eco.price_cents, 700 + Math.round(Math.max(0, eco.distance_m - 2000) * 250 / 1000));

  // auditoria registrou
  const audit = await admin.req('GET', '/api/admin/audit');
  assert.ok(audit.data.logs.some((l: any) => l.action === 'settings_update'));

  // calculadora com a comissão nova
  const calc = await admin.req('POST', '/api/admin/calc', { category: 'economica', distance_km: 5 });
  assert.equal(calc.data.commission_pct, 20);
  assert.equal(calc.data.price_cents, 700 + 3 * 250);

  // restaura comissão
  await admin.req('PUT', '/api/admin/settings', { settings: { commission_pct: '15' } });
});

test('bloqueio de usuário derruba sessão e tira motorista do ar', async () => {
  const list = await admin.req('GET', '/api/admin/drivers?status=approved');
  const d2 = list.data.drivers.find((d: any) => d.email === 'carlos@teste.com');
  assert.equal((await admin.req('POST', `/api/admin/users/${d2.user_id}/block`,
    { blocked: true, reason: 'teste de bloqueio' })).status, 200);
  // sessão derrubada
  assert.equal((await driver2.req('GET', '/api/me')).status, 401);
  // não conta mais como online
  const stats = await passenger.req('GET', '/api/public/stats');
  assert.equal(stats.data.online_drivers, 1);
  await admin.req('POST', `/api/admin/users/${d2.user_id}/block`, { blocked: false });
});

test('dashboard consolida os números', async () => {
  const r = await admin.req('GET', '/api/admin/dashboard');
  assert.equal(r.status, 200);
  assert.ok(r.data.totals.passengers >= 2);
  assert.equal(r.data.totals.drivers_approved, 2);
  assert.ok(r.data.totals.rides_completed >= 1);
  assert.ok(r.data.totals.commission_cents > 0);
  assert.equal(Object.keys(r.data.series).length, 14);
});

test('suporte: passageiro envia, admin responde', async () => {
  assert.equal((await passenger.req('POST', '/api/support',
    { subject: 'Dúvida', body: 'Como altero meu telefone?' })).status, 201);
  const list = await admin.req('GET', '/api/admin/support');
  const msg = list.data.messages[0];
  assert.equal((await admin.req('POST', `/api/admin/support/${msg.id}/reply`,
    { body: 'Na aba Perfil você pode editar.' })).status, 201);
  const mine = await passenger.req('GET', '/api/support');
  assert.equal(mine.data.replies.length, 1);
});
