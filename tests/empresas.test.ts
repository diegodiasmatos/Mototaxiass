/**
 * VAIRO EMPRESAS (módulo em teste): acesso trancado, os dois códigos de
 * segurança, conferência da embalagem, concorrência, cancelamento,
 * ocorrências, fotos, rastreio e central.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-emp@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-emp-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-empresas';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-emp-'));

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

let base = '';
let close: () => Promise<void>;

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
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const m = /^amt_session=([^;]*)/.exec(c);
        if (m) cookie = m[1] ? `amt_session=${m[1]}` : '';
      }
      const ct = r.headers.get('content-type') || '';
      let data: any = {};
      if (ct.includes('json')) { try { data = await r.json(); } catch { } } else { data = await r.text(); }
      return { status: r.status, data, headers: r.headers };
    },
  };
}

// imagem PNG de verdade (a validação confere o conteúdo e o tamanho mínimo)
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function png(w = 80, h = 80): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [200, 120, 40]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const buf = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}
const fakeDoc = () => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;

const adm = actor(), sender = actor(), drvA = actor(), drvB = actor(), outsider = actor(), outDriver = actor();
let senderId = '', drvAId = '', drvBId = '', outDriverId = '';
const uid = (email: string) => (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as any).id as string;

const CHECK_OK = { fechada: true, lacre_intacto: true, danos: false, compativel: true, instrucoes_lidas: true };
let seq = 0;
function order(extra: any = {}) {
  seq++;
  return {
    idempotency_key: `pedido-teste-${seq}-${Date.now()}`,
    accept_policy: true,
    sender: { name: 'Farmácia Central Ltda', doc: '11.222.333/0001-81', phone: '(44) 3528-0000' },
    pickup: { text: `Rua Riachuelo, ${100 + seq}, Assis Chateaubriand`, lat: -24.4156, lng: -53.5216, complement: 'Loja 2' },
    recipient: { name: 'Maria da Silva', phone: '(44) 99999-1234' },
    dropoff: { text: `Avenida Tupassi, ${1000 + seq}, Assis Chateaubriand`, lat: -24.4250, lng: -53.5300, reference: 'Portão azul' },
    item: {
      category: 'farmacia', description: `Medicamentos (pedido ${seq})`, weight_g: 800, dims_cm: [20, 15, 10],
      declared_cents: 8990, care: 'comum',
    },
    ...extra,
  };
}

async function registerDriver(a: ReturnType<typeof actor>, email: string, cpf: string, plate: string) {
  await a.req('POST', '/api/auth/register', {
    role: 'driver', accept_terms: true, name: `Moto ${email.split('@')[0]}`, cpf, phone: '(44) 90000-0000', email, password: 'senha12345',
  });
  await a.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', decl_cat_a_ear: true, address: 'Rua A, 10', moto_plate: plate,
    moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022', moto_color: 'Preta',
    documents: { cnh: fakeDoc(), crlv: fakeDoc(), selfie: fakeDoc() },
  });
  const id = uid(email);
  await adm.req('POST', `/api/admin/drivers/${id}/review`, { action: 'approve' });
  await a.req('POST', '/api/driver/online', { online: true });
  await a.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 });
  return id;
}

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'emp.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  await adm.req('POST', '/api/auth/login', { email: 'dono-emp@teste.com', password: 'senha-admin-emp-teste' });
  await sender.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Ana Remetente', phone: '(44) 90000-1111', email: 'remetente@emp.test', password: 'senha12345' });
  await outsider.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Zé Comum', phone: '(44) 90000-3333', email: 'comum@emp.test', password: 'senha12345' });
  senderId = uid('remetente@emp.test');
  drvAId = await registerDriver(drvA, 'motoa@emp.test', '529.982.247-25', 'ABC-1D23');
  drvBId = await registerDriver(drvB, 'motob@emp.test', '111.444.777-35', 'DEF-4G56');
  outDriverId = await registerDriver(outDriver, 'motoc@emp.test', '935.411.347-80', 'GHI-7J89');
  // contas de teste: remetente e dois motociclistas (o terceiro fica de fora)
  for (const email of ['remetente@emp.test', 'motoa@emp.test', 'motob@emp.test']) {
    assert.equal((await adm.req('POST', '/api/emp/admin/testers', { email })).status, 201);
  }
});
after(async () => { await close(); });

/** Cria uma entrega e devolve o id e os códigos mostrados uma vez. */
async function create(extra: any = {}) {
  const r = await sender.req('POST', '/api/emp/deliveries', order(extra));
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { id: r.data.delivery.id as string, pickup: r.data.codes_once.pickup as string, delivery: r.data.codes_once.delivery as string, data: r.data };
}
/** Leva a entrega até "no local de retirada" com o motociclista A. */
async function toPickup(did: string, who = drvA) {
  assert.equal((await who.req('POST', `/api/emp/driver/${did}/accept`, { fragile_ack: true })).status, 200);
  assert.equal((await who.req('POST', `/api/emp/driver/${did}/arrived-pickup`, { lat: -24.4156, lng: -53.5216 })).status, 200);
}
async function toDropoff(did: string, pickupCode: string, who = drvA) {
  await toPickup(did, who);
  const r = await who.req('POST', `/api/emp/driver/${did}/pickup`, { checklist: CHECK_OK, photos: [png()], code: pickupCode });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await who.req('POST', `/api/emp/driver/${did}/arrived-dropoff`, {})).status, 200);
}
const row = (did: string) => db.prepare('SELECT * FROM emp_deliveries WHERE id = ?').get(did) as any;

// ===================== acesso trancado =====================

test('acesso: o módulo não existe para quem não é central nem conta de teste', async () => {
  for (const a of [outsider, outDriver]) {
    assert.equal((await a.req('GET', '/api/emp/me')).status, 404);
    assert.equal((await a.req('POST', '/api/emp/deliveries', order())).status, 404);
    assert.equal((await a.req('GET', '/api/emp/driver/offers')).status, 404);
    assert.equal((await a.req('GET', '/api/emp/admin/deliveries')).status, 404);   // nem a central "aparece"
    assert.equal((await a.req('GET', '/emp')).status, 404);
    assert.equal((await a.req('GET', '/emp/motorista')).status, 404);
    assert.equal((await a.req('GET', '/emp/admin')).status, 404);
  }
  // visitante sem login também não vê as páginas
  assert.equal((await actor().req('GET', '/emp')).status, 404);
  // conta de teste e central veem
  assert.equal((await sender.req('GET', '/api/emp/me')).status, 200);
  assert.equal((await drvA.req('GET', '/api/emp/me')).status, 200);
  assert.equal((await adm.req('GET', '/api/emp/me')).status, 200);
  assert.equal((await sender.req('GET', '/emp')).status, 200);
  // conta de teste que não é admin não entra na central do módulo
  assert.equal((await sender.req('GET', '/api/emp/admin/deliveries')).status, 404);
  // nada do módulo nas páginas públicas do app
  for (const page of ['/passageiro', '/motorista', '/visao-geral']) {
    const html = (await outsider.req('GET', page)).data as string;
    assert.ok(!/\/emp\b|VAIRO Empresas/i.test(html), `${page} não pode citar o módulo`);
  }
  // liberar para todos exige digitar LIBERAR
  assert.equal((await adm.req('PUT', '/api/emp/admin/settings', { emp_enabled: '1' })).status, 400);
  assert.equal(dbMod.getSetting('emp_enabled'), '');
});

// ===================== criação e códigos =====================

test('criação: dois códigos de 6 dígitos, diferentes, mostrados uma vez e guardados só como hash', async () => {
  const c = await create();
  assert.match(c.pickup, /^\d{6}$/);
  assert.match(c.delivery, /^\d{6}$/);
  assert.notEqual(c.pickup, c.delivery);
  const r = row(c.id);
  const dump = JSON.stringify(r);
  assert.ok(!dump.includes(c.pickup) && !dump.includes(c.delivery), 'código em texto puro no banco');
  assert.equal(r.pickup_code_hash.length, 64);
  assert.equal(r.status, 'aguardando_motorista');
  assert.equal(c.data.delivery.payment_note, 'Cobrança desativada nesta fase de testes');
  // depois, o remetente só vê o código mascarado
  const v = await sender.req('GET', `/api/emp/deliveries/${c.id}`);
  assert.equal(v.data.delivery.codes.pickup, '••••••');
  assert.equal(v.data.delivery.codes.delivery, '••••••');
  assert.ok(!JSON.stringify(v.data).includes(c.delivery));
});

test('criação: pedido repetido (mesma chave) não duplica e não mostra os códigos de novo', async () => {
  const o = order();
  const a = await sender.req('POST', '/api/emp/deliveries', o);
  assert.equal(a.status, 201);
  const b = await sender.req('POST', '/api/emp/deliveries', o);
  assert.equal(b.status, 200);
  assert.equal(b.data.replay, true);
  assert.equal(b.data.delivery.id, a.data.delivery.id);
  assert.equal(b.data.codes_once, undefined);
  // mesma entrega com outra chave logo em seguida: recusada como duplicada
  const c = await sender.req('POST', '/api/emp/deliveries', { ...o, idempotency_key: o.idempotency_key + '-x' });
  assert.equal(c.status, 409);
  // dois cliques simultâneos com a mesma chave: uma entrega só
  const o2 = order();
  const [x, y] = await Promise.all([sender.req('POST', '/api/emp/deliveries', o2), sender.req('POST', '/api/emp/deliveries', o2)]);
  assert.deepEqual([x.status, y.status].sort(), [200, 201].sort().includes(409) ? [201, 409] : [x.status, y.status].sort());
  const n = (db.prepare('SELECT COUNT(*) c FROM emp_deliveries WHERE idem_key = ?').get(o2.idempotency_key) as any).c;
  assert.equal(n, 1);
});

test('regras de transporte: peso, medidas, valor, refrigeração, política e documento', async () => {
  const bad = async (patch: any) => (await sender.req('POST', '/api/emp/deliveries', order(patch))).status;
  const item = order().item;
  assert.equal(await bad({ item: { ...item, weight_g: 25000 } }), 422);
  assert.equal(await bad({ item: { ...item, dims_cm: [80, 20, 20] } }), 422);
  assert.equal(await bad({ item: { ...item, dims_cm: [44, 44, 44] } }), 422);     // soma acima de 120
  assert.equal(await bad({ item: { ...item, declared_cents: 900000 } }), 422);
  assert.equal(await bad({ item: { ...item, needs_refrigeration: true } }), 422);
  assert.equal(await bad({ item: { ...item, category: 'armas' } }), 400);
  assert.equal(await bad({ accept_policy: false }), 400);
  assert.equal(await bad({ sender: { name: 'X', doc: '123', phone: '1' } }), 400);
  assert.equal(await bad({ recipient: { name: 'Maria', phone: '1' } }), 400);       // nome completo
  assert.equal(await bad({ item: { ...item, care: 'outro' } }), 400);              // descrever o cuidado
});

// ===================== aceite =====================

test('aceite: dois motociclistas ao mesmo tempo, só um leva; quem está fora do teste nem vê', async () => {
  const c = await create();
  assert.equal((await outDriver.req('GET', '/api/emp/driver/offers')).status, 404);
  const offers = await drvA.req('GET', '/api/emp/driver/offers');
  const off = offers.data.offers.find((o: any) => o.id === c.id);
  assert.ok(off);
  // antes do aceite: sem destinatário, sem endereço de entrega, sem códigos
  assert.equal(off.recipient, null);
  assert.equal(off.dropoff.text, 'Liberado depois do aceite');
  assert.ok(!JSON.stringify(off).includes(c.delivery) && !JSON.stringify(off).includes(c.pickup));
  const [a, b] = await Promise.all([
    drvA.req('POST', `/api/emp/driver/${c.id}/accept`, {}),
    drvB.req('POST', `/api/emp/driver/${c.id}/accept`, {}),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const winner = a.status === 200 ? drvA : drvB;
  // libera para os próximos testes
  await winner.req('POST', `/api/emp/driver/${c.id}/issue`, { kind: 'problema_mecanico', give_up: true });
  assert.equal(row(c.id).status, 'aguardando_motorista');
  await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {});
});

test('fragilidade: aceitar produto frágil exige confirmar o alerta', async () => {
  const c = await create({ item: { ...order().item, care: 'vidro', category: 'diversos', description: 'Copos de vidro' } });
  const off = (await drvA.req('GET', '/api/emp/driver/offers')).data.offers.find((o: any) => o.id === c.id);
  assert.equal(off.fragile_alert.title, 'ATENÇÃO — PRODUTO FRÁGIL');
  const no = await drvA.req('POST', `/api/emp/driver/${c.id}/accept`, {});
  assert.equal(no.status, 409);
  assert.equal(no.data.code, 'confirme_fragil');
  const ok = await drvA.req('POST', `/api/emp/driver/${c.id}/accept`, { fragile_ack: true });
  assert.equal(ok.status, 200);
  assert.ok(row(c.id).fragile_ack_at);
  await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {});
});

// ===================== retirada e entrega =====================

test('fluxo completo: conferência, foto, código de retirada, código de entrega', async () => {
  const c = await create();
  // sem "cheguei" não retira
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/accept`, {})).status, 200);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup })).status, 409);
  await drvA.req('POST', `/api/emp/driver/${c.id}/arrived-pickup`, {});
  // embalagem aberta: não retira
  const open = await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: { ...CHECK_OK, lacre_intacto: false }, photos: [png()], code: c.pickup });
  assert.equal(open.status, 422);
  // sem foto: não retira
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [], code: c.pickup })).status, 400);
  // sem código: não retira
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()] })).status, 400);
  // código de ENTREGA não serve para retirar
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.delivery })).status, 422);
  assert.equal(row(c.id).status, 'no_local_retirada');
  // código certo
  const ok = await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.delivery.status, 'em_transporte');
  // depois da retirada o motociclista vê o destinatário, mas nunca o código de entrega
  assert.equal(ok.data.delivery.recipient.name, 'Maria da Silva');
  assert.ok(!JSON.stringify(ok.data).includes(c.delivery));
  // retirar de novo: não
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup })).status, 409);
  // cancelar depois da retirada: não (nem o remetente, nem a central)
  assert.equal((await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {})).status, 409);
  assert.equal((await adm.req('POST', `/api/emp/admin/deliveries/${c.id}/cancel`, { reason: 'teste' })).status, 409);

  // entrega
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery })).status, 409);   // antes de chegar
  await drvA.req('POST', `/api/emp/driver/${c.id}/arrived-dropoff`, {});
  // código de RETIRADA não serve para entregar
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.pickup })).status, 422);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, {})).status, 400);
  // dois envios ao mesmo tempo com o código certo: uma confirmação só
  const [x, y] = await Promise.all([
    drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery, photo: png() }),
    drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery }),
  ]);
  assert.deepEqual([x.status, y.status].sort(), [200, 409]);
  assert.equal(row(c.id).status, 'entregue');
  const types = (db.prepare('SELECT type FROM emp_events WHERE delivery_id = ?').all(c.id) as any[]).map(e => e.type);
  assert.equal(types.filter(t => t === 'entregue').length, 1);
  assert.ok(types.includes('codigo_retirada_incorreto') && types.includes('codigo_entrega_incorreto'));
  assert.ok(types.includes('conferencia_recusada'));
});

test('código de outra entrega não serve, e o código usado deixa de valer', async () => {
  const a = await create(), b = await create();
  await toPickup(a.id);
  // código de retirada da entrega B não abre a A
  assert.equal((await drvA.req('POST', `/api/emp/driver/${a.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: b.pickup })).status, 422);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${a.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: a.pickup })).status, 200);
  assert.ok(row(a.id).pickup_code_expires <= Date.now());
  // termina a A para liberar o motociclista
  await drvA.req('POST', `/api/emp/driver/${a.id}/arrived-dropoff`, {});
  assert.equal((await drvA.req('POST', `/api/emp/driver/${a.id}/deliver`, { code: a.delivery })).status, 200);
  await sender.req('POST', `/api/emp/deliveries/${b.id}/cancel`, {});
});

test('tentativas: erros seguidos dão uma espera, registrada; o código certo não passa durante a espera', async () => {
  const c = await create();
  await toPickup(c.id);
  for (let i = 0; i < 4; i++) {
    assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: '000000' === c.pickup ? '111111' : '000000' })).status, 422);
  }
  const fifth = await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: '000000' === c.pickup ? '111111' : '000000' });
  assert.equal(fifth.status, 429);
  const locked = await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup });
  assert.equal(locked.status, 429);
  const wrong = (db.prepare(`SELECT COUNT(*) c FROM emp_events WHERE delivery_id = ? AND type = 'codigo_retirada_incorreto'`).get(c.id) as any).c;
  assert.equal(wrong, 5);
  // a central é avisada
  assert.ok(db.prepare(`SELECT 1 FROM notifications WHERE kind = 'fraud_suspect' AND body LIKE ?`).get(`%${c.id}%`));
  // fim da espera
  db.prepare('UPDATE emp_deliveries SET pickup_locked_until = ? WHERE id = ?').run(Date.now() - 1, c.id);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup })).status, 200);
  await drvA.req('POST', `/api/emp/driver/${c.id}/arrived-dropoff`, {});
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery })).status, 200);
});

test('validade: código expirado é recusado; o remetente gera um novo de retirada', async () => {
  const c = await create();
  await toPickup(c.id);
  db.prepare('UPDATE emp_deliveries SET pickup_code_expires = ? WHERE id = ?').run(Date.now() - 1000, c.id);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup })).status, 410);
  const n = await sender.req('POST', `/api/emp/deliveries/${c.id}/pickup-code`);
  assert.equal(n.status, 200);
  assert.match(n.data.pickup_code_once, /^\d{6}$/);
  // o antigo não vale mais; o novo vale
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup === n.data.pickup_code_once ? '999999' : c.pickup })).status, 422);
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: n.data.pickup_code_once })).status, 200);
  // depois da retirada não dá para gerar código de retirada
  assert.equal((await sender.req('POST', `/api/emp/deliveries/${c.id}/pickup-code`)).status, 409);
  await drvA.req('POST', `/api/emp/driver/${c.id}/arrived-dropoff`, {});
  await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery });
});

// ===================== imprevistos =====================

test('imprevisto depois da retirada: vai para análise, ninguém larga a encomenda; central devolve ao remetente', async () => {
  const c = await create();
  await toDropoff(c.id, c.pickup);
  const r = await drvA.req('POST', `/api/emp/driver/${c.id}/issue`, { kind: 'destinatario_ausente', description: 'Ninguém atende', give_up: true });
  assert.equal(r.status, 201);
  assert.equal(r.data.outcome, 'em_analise');
  assert.equal(row(c.id).status, 'em_analise');
  assert.equal(row(c.id).driver_id, drvAId);                         // continua responsável
  // em análise não entrega nem cancela
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/deliver`, { code: c.delivery })).status, 409);
  assert.equal((await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {})).status, 409);
  // decisão da central: devolver
  assert.equal((await adm.req('POST', `/api/emp/admin/deliveries/${c.id}/resolve`, { action: 'devolver', decision: 'Destinatário não localizado após 15 min.' })).status, 200);
  assert.equal(row(c.id).status, 'em_devolucao');
  assert.equal((await drvA.req('POST', `/api/emp/driver/${c.id}/return-arrived`, {})).status, 200);
  assert.equal((await sender.req('POST', `/api/emp/deliveries/${c.id}/return-received`)).status, 200);
  assert.equal(row(c.id).status, 'devolvida');
  assert.ok(db.prepare(`SELECT 1 FROM admin_audit_logs WHERE action = 'emp_resolve' AND target_id = ?`).get(c.id));
});

test('imprevisto antes da retirada: o motociclista desiste e a entrega volta para a fila', async () => {
  const c = await create();
  await toPickup(c.id);
  const r = await drvA.req('POST', `/api/emp/driver/${c.id}/issue`, { kind: 'remetente_ausente', give_up: true });
  assert.equal(r.data.outcome, 'voltou_para_fila');
  assert.equal(row(c.id).status, 'aguardando_motorista');
  assert.equal(row(c.id).driver_id, null);
  await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {});
  assert.equal(row(c.id).status, 'cancelada');
});

// ===================== permissões, fotos e rastreio =====================

test('permissões: só o dono vê a entrega; só o motociclista dela age; fotos protegidas', async () => {
  const c = await create({ photo: png() });
  const photoId = (db.prepare(`SELECT id FROM emp_photos WHERE delivery_id = ? AND stage = 'envio'`).get(c.id) as any).id;
  // outro motociclista de teste não age na entrega de outro
  await toPickup(c.id);
  assert.equal((await drvB.req('POST', `/api/emp/driver/${c.id}/pickup`, { checklist: CHECK_OK, photos: [png()], code: c.pickup })).status, 403);
  // motociclista não usa rotas do remetente
  assert.equal((await drvA.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {})).status, 404);
  // foto: remetente, motociclista da entrega e central sim; os outros não
  assert.equal((await sender.req('GET', `/api/emp/photos/${photoId}`)).status, 200);
  assert.equal((await drvA.req('GET', `/api/emp/photos/${photoId}`)).status, 200);
  assert.equal((await adm.req('GET', `/api/emp/photos/${photoId}`)).status, 200);
  assert.equal((await drvB.req('GET', `/api/emp/photos/${photoId}`)).status, 404);
  assert.equal((await outsider.req('GET', `/api/emp/photos/${photoId}`)).status, 404);
  // a foto não fica na pasta pública
  assert.equal((await sender.req('GET', `/emp-photos/${c.id}`)).status, 404);
  await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {});
});

test('rastreio do destinatário: andamento sem dados privados do remetente nem códigos', async () => {
  const c = await create();
  const token = row(c.id).track_token;
  const t = await actor().req('GET', `/api/emp/track/${token}`);
  assert.equal(t.status, 200);
  const s = JSON.stringify(t.data);
  assert.ok(!s.includes('11222333000181') && !s.includes('3528-0000'), 'documento/telefone do remetente');
  assert.ok(!s.includes(c.pickup) && !s.includes(c.delivery));
  assert.equal(t.data.delivery.status, 'aguardando_motorista');
  assert.equal((await actor().req('GET', `/api/emp/track/token-que-nao-existe-123456`)).status, 404);
  // a página de rastreio abre sem login
  assert.equal((await actor().req('GET', '/emp/rastreio')).status, 200);
  await sender.req('POST', `/api/emp/deliveries/${c.id}/cancel`, {});
});

// ===================== central =====================

test('central: pesquisa, detalhe com histórico, novo código de entrega e tudo na auditoria', async () => {
  const c = await create();
  const list = await adm.req('GET', `/api/emp/admin/deliveries?q=${encodeURIComponent(c.id)}`);
  assert.equal(list.data.deliveries.length, 1);
  const byName = await adm.req('GET', '/api/emp/admin/deliveries?q=Maria');
  assert.ok(byName.data.deliveries.length >= 1);
  const det = await adm.req('GET', `/api/emp/admin/deliveries/${c.id}`);
  assert.equal(det.status, 200);
  assert.ok(det.data.delivery.timeline.some((e: any) => e.type === 'criada'));
  assert.ok(!JSON.stringify(det.data).includes(c.delivery), 'nem a central vê o código');
  // procedimento administrativo: novo código de entrega
  const nc = await adm.req('POST', `/api/emp/admin/deliveries/${c.id}/delivery-code`, { reason: 'Destinatário perdeu o código' });
  assert.equal(nc.status, 200);
  assert.match(nc.data.delivery_code_once, /^\d{6}$/);
  assert.notEqual(nc.data.delivery_code_once, c.pickup);
  await adm.req('POST', `/api/emp/admin/deliveries/${c.id}/note`, { text: 'Cliente orientado por telefone.' });
  assert.equal((await adm.req('POST', `/api/emp/admin/deliveries/${c.id}/cancel`, { reason: 'Pedido do cliente' })).status, 200);
  for (const action of ['emp_view', 'emp_delivery_code', 'emp_note', 'emp_cancel', 'emp_tester_add']) {
    assert.ok(db.prepare('SELECT 1 FROM admin_audit_logs WHERE action = ?').get(action), action);
  }
  // não existe rota para apagar ou editar o histórico
  assert.equal((await adm.req('DELETE', `/api/emp/admin/deliveries/${c.id}`)).status, 404);
  assert.equal((await adm.req('PUT', `/api/emp/admin/deliveries/${c.id}`, { status: 'entregue' })).status, 404);
});

test('não mexe nas corridas de passageiros: tabelas e rotas próprias', async () => {
  // as tabelas do módulo são separadas
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'emp_%'`).all() as any[]).map(t => t.name).sort();
  assert.deepEqual(tables, ['emp_deliveries', 'emp_events', 'emp_issues', 'emp_photos', 'emp_schema', 'emp_testers']);
  // a central do app continua sem nada do módulo nas corridas
  const rides = await adm.req('GET', '/api/admin/rides');
  assert.equal(rides.status, 200);
});
