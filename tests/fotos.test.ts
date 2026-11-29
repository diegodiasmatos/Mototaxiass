/**
 * Fotos de perfil: envio real (bytes no disco + referência no banco), troca,
 * remoção, permanência depois de sair e entrar, quem pode ver, avatar padrão,
 * arquivos inválidos/grandes e metadados (GPS) retirados.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';

process.env.GEO_OFFLINE = '1';
process.env.ADMIN_EMAIL = 'dono-foto@teste.com';
process.env.ADMIN_PASSWORD = 'senha-admin-foto-teste';
process.env.SESSION_SECRET = 'segredo-de-teste-fotos';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'assis-foto-'));

const { start } = await import('../server/index.ts');
const dbMod = await import('../server/db.ts');
const photos = await import('../server/photos.ts');
const db = { prepare: (sql: string) => dbMod.db.prepare(sql) };

// ---------- imagens de verdade, montadas byte a byte ----------
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** PNG RGB válido w×h, com cor e (opcional) um bloco de texto/EXIF. */
function png(w: number, h: number, rgb = [220, 243, 2], meta = false): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(meta ? [chunk('tEXt', Buffer.from('Comment\0GPS -24.41,-53.52 casa do usuario', 'latin1')),
      chunk('eXIf', Buffer.from('MM\0*GPSLatitude', 'latin1'))] : []),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
/** JPEG com APP1/EXIF (com "GPS") e quadro SOF0 de w×h. */
function jpegWithExif(w: number, h: number): Buffer {
  const seg = (m: number, data: Buffer) => { const l = Buffer.alloc(2); l.writeUInt16BE(data.length + 2); return Buffer.concat([Buffer.from([0xff, m]), l, data]); };
  const sof = Buffer.alloc(15); sof[0] = 8; sof.writeUInt16BE(h, 1); sof.writeUInt16BE(w, 3); sof[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    seg(0xe1, Buffer.from('Exif\0\0GPSLatitude=-24.41;GPSLongitude=-53.52', 'latin1')),
    seg(0xfe, Buffer.from('comentario da camera', 'latin1')),
    seg(0xc0, sof),
    seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.alloc(400, 0x55), Buffer.from([0xff, 0xd9]),
  ]);
}
/** WebP (VP8X) com bloco EXIF. */
function webpWithExif(w: number, h: number): Buffer {
  const c = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([Buffer.from(t, 'latin1'), l, d, d.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]); };
  const x = Buffer.alloc(10); x[0] = 0x08; x.writeUIntLE(w - 1, 4, 3); x.writeUIntLE(h - 1, 7, 3);
  const vp8 = Buffer.alloc(30); vp8[3] = 0x9d; vp8[4] = 0x01; vp8[5] = 0x2a; vp8.writeUInt16LE(w, 6); vp8.writeUInt16LE(h, 8);
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), c('VP8X', x), c('VP8 ', vp8), c('EXIF', Buffer.from('GPSLatitude-24.41', 'latin1'))]);
  const head = Buffer.alloc(8); head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
const jpegDoc = () => `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3996, 7)]).toString('base64')}`;

let base = '';
let close: () => Promise<void>;
function actor() {
  let cookie = '';
  const a = {
    async req(method: string, p: string, body?: unknown) {
      const r = await fetch(base + p, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      a.take(r);
      let data: any = {};
      try { data = await r.json(); } catch { }
      return { status: r.status, data };
    },
    take(r: Response) {
      for (const c of r.headers.getSetCookie?.() ?? []) {
        const m = /^amt_session=([^;]*)/.exec(c);
        if (m) cookie = m[1] ? `amt_session=${m[1]}` : '';
      }
    },
    /** Envio como o app faz: PUT com os bytes da imagem. */
    async upload(buf: Buffer, type: string) {
      const r = await fetch(base + '/api/me/photo', { method: 'PUT', body: buf, headers: { 'Content-Type': type, ...(cookie ? { Cookie: cookie } : {}) } });
      let data: any = {};
      try { data = await r.json(); } catch { }
      return { status: r.status, data };
    },
    async get(p: string) {
      const r = await fetch(base + p, { headers: cookie ? { Cookie: cookie } : {} });
      return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()) };
    },
    logout() { cookie = ''; },
  };
  return a;
}
const ORIGIN = { lat: -24.4156, lng: -53.5216, text: 'Centro, Assis Chateaubriand' };
const DEST = { lat: -24.4450, lng: -53.5400, text: 'Jardim Paraná, Assis Chateaubriand' };
const pax = actor(), pax2 = actor(), drv = actor(), drv2 = actor(), adm = actor(), anon = actor();
const uid = (email: string) => (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as any).id;
const userRow = (email: string) => db.prepare('SELECT photo, photo_id FROM users WHERE email = ?').get(email) as any;
const photoDir = (email: string) => path.join(process.env.DATA_DIR!, 'photos', uid(email));
const filesOf = (email: string) => { try { return fs.readdirSync(photoDir(email)); } catch { return []; } };

async function newDriver(a: ReturnType<typeof actor>, email: string, cpf: string, plate: string) {
  await a.req('POST', '/api/auth/register', { role: 'driver', accept_terms: true, name: 'Moto ' + email.split('@')[0],
    cpf, phone: '(44) 90000-4141', email, password: 'senha12345' });
  await a.req('POST', '/api/driver/apply', {
    birth_date: '1990-01-01', cnh_expiry: '2031-01-01', cnh_first_date: '2012-05-10', decl_cat_a_ear: true,
    address: 'Rua A, 10', moto_plate: plate, moto_brand: 'Honda', moto_model: 'CG 160', moto_year: '2022',
    moto_color: 'Preta', documents: { cnh: jpegDoc(), crlv: jpegDoc(), selfie: jpegDoc() },
  });
  await adm.req('POST', `/api/admin/drivers/${uid(email)}/review`, { action: 'approve' });
}

before(async () => {
  const s = await start({ port: 0, quiet: true, dbPath: path.join(process.env.DATA_DIR!, 'fotos.db') });
  base = `http://127.0.0.1:${s.port}`;
  close = s.close;
  await adm.req('POST', '/api/auth/login', { email: 'dono-foto@teste.com', password: 'senha-admin-foto-teste' });
  await pax.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Paula Passageira',
    phone: '(44) 90000-5151', email: 'paula@foto.test', password: 'senha12345' });
  await pax2.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Outro Passageiro',
    phone: '(44) 90000-5252', email: 'outro@foto.test', password: 'senha12345' });
  await newDriver(drv, 'davi@foto.test', '529.982.247-25', 'FOT-1A23');
  await newDriver(drv2, 'outro.moto@foto.test', '111.444.777-35', 'FOT-2B34');
  await dbMod.db.prepare(`UPDATE app_settings SET value = '0' WHERE key = 'night_fare_enabled'`).run();
});
after(async () => { await close(); });

// ================= conferência dos arquivos =================

test('reconhece o tipo pelos bytes e lê as dimensões', () => {
  assert.deepEqual(photos.sniffImage(png(300, 200)), { mime: 'image/png', width: 300, height: 200 });
  assert.deepEqual(photos.sniffImage(jpegWithExif(640, 480)), { mime: 'image/jpeg', width: 640, height: 480 });
  assert.deepEqual(photos.sniffImage(webpWithExif(512, 512)), { mime: 'image/webp', width: 512, height: 512 });
  assert.equal(photos.sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'.padEnd(200))), null);
  assert.equal(photos.sniffImage(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(200)])), null);
});

test('retira EXIF/GPS, comentários e textos sem estragar a imagem', () => {
  for (const [buf, mime] of [[jpegWithExif(640, 480), 'image/jpeg'], [png(100, 100, [1, 2, 3], true), 'image/png'], [webpWithExif(256, 256), 'image/webp']] as const) {
    const out = photos.stripMetadata(buf, mime);
    assert.ok(buf.includes('GPS'), 'a original tinha GPS');
    assert.ok(!out.includes('GPS'), `${mime}: GPS retirado`);
    assert.deepEqual(photos.sniffImage(out)?.mime, mime, `${mime}: continua válida`);
    assert.ok(out.length < buf.length);
  }
  const w = photos.stripMetadata(webpWithExif(256, 256), 'image/webp');
  assert.equal(w.readUInt32LE(4), w.length - 8, 'tamanho RIFF corrigido');
  assert.equal(w[20] & 0x08, 0, 'sinal de EXIF desligado');
  // o PNG limpo ainda é um PNG íntegro (blocos com CRC certos)
  const p = photos.stripMetadata(png(100, 100, [1, 2, 3], true), 'image/png');
  assert.ok(p.includes(Buffer.from('IDAT')) && p.includes(Buffer.from('IEND')));
});

// ================= passageiro =================

test('passageiro sem foto: avatar padrão (photo = null)', async () => {
  const me = await pax.req('GET', '/api/me');
  assert.equal(me.data.user.photo, null);
});

test('passageiro: adicionar pela galeria (PNG) grava o arquivo e a referência', async () => {
  const r = await pax.upload(png(800, 600), 'image/png');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.photo, /^\/api\/photos\/ph_[0-9a-f]{18}$/);
  const row = userRow('paula@foto.test');
  assert.equal(r.data.photo, `/api/photos/${row.photo_id}`);
  assert.equal(row.photo, null, 'nada de imagem dentro da tabela de usuários');
  const meta = db.prepare('SELECT * FROM profile_photos WHERE id = ?').get(row.photo_id) as any;
  assert.deepEqual([meta.mime, meta.width, meta.height], ['image/png', 800, 600]);
  const files = filesOf('paula@foto.test');
  assert.deepEqual(files, [meta.file_name]);
  const onDisk = fs.readFileSync(path.join(photoDir('paula@foto.test'), files[0]));
  assert.equal(onDisk.length, meta.bytes);
  assert.equal((fs.statSync(path.join(photoDir('paula@foto.test'), files[0])).mode & 0o777), 0o600);
  // o próprio passageiro baixa a mesma imagem
  const g = await pax.get(r.data.photo);
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'image/png');
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.match(g.headers.get('cache-control')!, /private.*immutable/);
  assert.ok(g.body.equals(onDisk));
});

test('passageiro: tirar foto pela câmera (JPEG com GPS) — localização retirada', async () => {
  const before = userRow('paula@foto.test').photo_id;
  const r = await pax.upload(jpegWithExif(1280, 960), 'image/jpeg');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const row = userRow('paula@foto.test');
  assert.notEqual(row.photo_id, before, 'endereço novo a cada troca (cache antigo não volta)');
  const g = await pax.get(r.data.photo);
  assert.equal(g.headers.get('content-type'), 'image/jpeg');
  assert.ok(!g.body.includes('GPS'), 'sem coordenadas no arquivo servido');
  // a foto anterior saiu do disco e do banco (não está mais em uso)
  assert.equal(filesOf('paula@foto.test').length, 1);
  assert.equal((db.prepare('SELECT COUNT(*) c FROM profile_photos WHERE user_id = ?').get(uid('paula@foto.test')) as any).c, 1);
  assert.equal((await pax.get(`/api/photos/${before}`)).status, 404);
});

test('passageiro: trocar a foto (WebP) e reenviar a mesma não duplica', async () => {
  const r1 = await pax.upload(webpWithExif(640, 640), 'image/webp');
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  const r2 = await pax.upload(webpWithExif(640, 640), 'image/webp');
  assert.equal(r2.data.photo, r1.data.photo, 'mesma imagem = mesmo arquivo');
  assert.equal(filesOf('paula@foto.test').length, 1);
  assert.equal((await pax.req('GET', '/api/me')).data.user.photo, r1.data.photo);
});

test('passageiro: a foto continua depois de sair e entrar de novo', async () => {
  const cur = userRow('paula@foto.test').photo_id;
  await pax.req('POST', '/api/auth/logout');
  pax.logout();
  assert.equal((await pax.get(`/api/photos/${cur}`)).status, 401, 'sem login não vê');
  const l = await pax.req('POST', '/api/auth/login', { email: 'paula@foto.test', password: 'senha12345' });
  assert.equal(l.data.user.photo, `/api/photos/${cur}`);
  assert.equal((await pax.req('GET', '/api/me')).data.user.photo, `/api/photos/${cur}`);
  assert.equal((await pax.get(`/api/photos/${cur}`)).status, 200);
});

test('passageiro: remover a foto apaga o arquivo e volta ao avatar padrão', async () => {
  const cur = userRow('paula@foto.test').photo_id;
  const r = await pax.req('DELETE', '/api/me/photo');
  assert.equal(r.status, 200);
  assert.equal(userRow('paula@foto.test').photo_id, null);
  assert.deepEqual(filesOf('paula@foto.test'), []);
  assert.equal((await pax.get(`/api/photos/${cur}`)).status, 404);
  assert.equal((await pax.req('GET', '/api/me')).data.user.photo, null);
  // trocar a própria foto não enche a tela de avisos "seus dados foram alterados"
  const n = db.prepare(`SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND kind = 'profile_updated'`).get(uid('paula@foto.test')) as any;
  assert.equal(n.c, 0);
});

// ================= arquivos inválidos =================

test('rejeita formato errado, disfarce, arquivo grande, pequeno e sem login', async () => {
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(500)]);
  assert.equal((await pax.upload(gif, 'image/gif')).status, 415, 'GIF não');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'.padEnd(300));
  assert.equal((await pax.upload(svg, 'image/png')).status, 415, 'SVG disfarçado de PNG');
  const html = Buffer.from('<html><script>alert(1)</script></html>'.padEnd(300));
  assert.equal((await pax.upload(html, 'image/jpeg')).status, 415, 'HTML disfarçado de JPEG');
  assert.equal((await pax.upload(png(200, 200), 'image/jpeg')).status, 415, 'PNG dito JPEG');
  assert.equal((await pax.upload(png(200, 200), 'application/octet-stream')).status, 415);
  assert.equal((await pax.upload(png(20, 20), 'image/png')).status, 400, 'pequena demais');
  // cabeçalho mentindo dimensões gigantes (bomba de descompressão)
  const bomb = png(10, 10); bomb.writeUInt32BE(50000, 16); bomb.writeUInt32BE(50000, 20);
  assert.equal((await pax.upload(bomb, 'image/png')).status, 400, 'resolução absurda');
  // acima de 5 MB
  const big = Buffer.concat([png(400, 400), Buffer.alloc(5 * 1024 * 1024 + 10, 1)]);
  const rb = await pax.upload(big, 'image/png');
  assert.equal(rb.status, 413);
  assert.match(rb.data.error, /5 MB/);
  assert.equal((await anon.upload(png(200, 200), 'image/png')).status, 401);
  assert.equal(userRow('paula@foto.test').photo_id, null, 'nada foi gravado');
  assert.deepEqual(filesOf('paula@foto.test'), []);
});

test('limite configurável pela central (1 a 10 MB)', async () => {
  assert.equal((await adm.req('PUT', '/api/admin/settings', { settings: { profile_photo_max_mb: 50 } })).status, 400);
  assert.equal((await adm.req('PUT', '/api/admin/settings', { settings: { profile_photo_max_mb: 1 } })).status, 200);
  const big = Buffer.concat([png(400, 400), Buffer.alloc(1.2 * 1024 * 1024, 1)]);
  const r = await pax.upload(big, 'image/png');
  assert.equal(r.status, 413);
  assert.match(r.data.error, /1 MB/);
  assert.equal((await pax.req('GET', '/api/config')).data.photo_max_mb, 1);
  await adm.req('PUT', '/api/admin/settings', { settings: { profile_photo_max_mb: 5 } });
});

// ================= mototaxista =================

test('mototaxista: galeria, câmera, troca, sair/entrar e remover', async () => {
  const email = 'davi@foto.test';
  const g = await drv.upload(png(700, 700, [10, 20, 30]), 'image/png');            // galeria
  assert.equal(g.status, 200, JSON.stringify(g.data));
  const c = await drv.upload(jpegWithExif(1080, 1080), 'image/jpeg');            // câmera
  assert.equal(c.status, 200);
  assert.notEqual(c.data.photo, g.data.photo);
  assert.equal(filesOf(email).length, 1, 'a anterior foi apagada');
  const t = await drv.upload(webpWithExif(600, 600), 'image/webp');               // troca
  assert.equal(t.status, 200);
  assert.equal(filesOf(email).length, 1);
  await drv.req('POST', '/api/auth/logout'); drv.logout();
  const l = await drv.req('POST', '/api/auth/login', { email, password: 'senha12345' });
  assert.equal(l.data.user.photo, t.data.photo, 'permanece depois de entrar de novo');
  assert.equal((await drv.req('GET', '/api/me')).data.user.photo, t.data.photo);
  assert.equal((await drv.req('DELETE', '/api/me/photo')).status, 200);
  assert.equal((await drv.req('GET', '/api/me')).data.user.photo, null);
  assert.deepEqual(filesOf(email), []);
});

test('cadastro do mototaxista (data URL antigo) também grava em arquivo', async () => {
  const dataUrl = `data:image/png;base64,${png(300, 300).toString('base64')}`;
  const r = await drv2.req('PATCH', '/api/me', { photo: dataUrl });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const row = userRow('outro.moto@foto.test');
  assert.ok(row.photo_id);
  assert.equal(row.photo, null);
  assert.equal(filesOf('outro.moto@foto.test').length, 1);
  assert.equal((await drv2.req('PATCH', '/api/me', { photo: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 415);
});

// ================= integração com a corrida =================

test('corrida: o mototaxista vê a foto do passageiro na oferta e o passageiro vê a do mototaxista', async () => {
  const pp = await pax.upload(png(500, 500, [200, 50, 50]), 'image/png');
  const dp = await drv.upload(png(500, 500, [50, 50, 200]), 'image/png');
  // antes de qualquer corrida, um não vê a foto do outro
  assert.equal((await drv.get(pp.data.photo)).status, 404);
  assert.equal((await pax.get(dp.data.photo)).status, 404);
  assert.equal((await pax2.get(pp.data.photo)).status, 404, 'outro passageiro não vê');

  await drv.req('POST', '/api/driver/online', { online: true });
  await drv.req('POST', '/api/driver/location', { lat: -24.4150, lng: -53.5210, accuracy_m: 10 });
  const q = await pax.req('POST', '/api/quotes', { origin: ORIGIN, dest: DEST });
  const rr = await pax.req('POST', '/api/rides', { quote_id: q.data.quotes[0].id, payment_method: 'dinheiro' });
  assert.equal(rr.status, 201, JSON.stringify(rr.data));
  const rid = rr.data.ride.id;

  // oferta: primeiro nome + foto do passageiro
  const offers = await drv.req('GET', '/api/driver/offers');
  const o = offers.data.offers.find((x: any) => x.id === rid);
  assert.deepEqual(o.passenger, { name: 'Paula', photo: pp.data.photo });
  assert.equal((await drv.get(pp.data.photo)).status, 200, 'mototaxista aprovado vê a foto na oferta');
  assert.equal((await pax2.get(pp.data.photo)).status, 404);

  assert.equal((await drv.req('POST', `/api/driver/rides/${rid}/accept`)).status, 200);
  const pv = await pax.req('GET', `/api/rides/${rid}`);
  assert.equal(pv.data.ride.driver.photo, dp.data.photo, 'passageiro recebe a foto do mototaxista');
  assert.equal((await pax.get(dp.data.photo)).status, 200);
  assert.equal((await pax2.get(dp.data.photo)).status, 404);
  const dv = await drv.req('GET', '/api/driver/me');
  assert.equal(dv.data.active_ride.passenger.photo, pp.data.photo, 'mototaxista vê a foto do passageiro na corrida');
  assert.equal(dv.data.active_ride.passenger.name, 'Paula');

  // o mototaxista troca a foto durante a corrida: a tela do passageiro recebe a nova
  const dp2 = await drv.upload(png(520, 520, [0, 120, 0]), 'image/png');
  assert.equal((await pax.req('GET', `/api/rides/${rid}`)).data.ride.driver.photo, dp2.data.photo);
  assert.equal((await pax.get(dp.data.photo)).status, 404, 'a antiga não existe mais');
  assert.equal((await pax.get(dp2.data.photo)).status, 200);

  // passageiro remove a foto: o mototaxista passa a ver o avatar padrão
  await pax.req('DELETE', '/api/me/photo');
  assert.equal((await drv.req('GET', '/api/driver/me')).data.active_ride.passenger.photo, null);
  await drv.req('POST', `/api/driver/rides/${rid}/cancel`, { reason: 'teste de foto' });
});

test('central vê as fotos; ninguém altera a foto de outra pessoa', async () => {
  const dp = (await drv.req('GET', '/api/me')).data.user.photo;
  assert.equal((await adm.get(dp)).status, 200);
  const ad = await adm.req('GET', `/api/admin/drivers/${uid('davi@foto.test')}`);
  assert.equal(ad.data.driver.photo, dp);
  // as rotas só aceitam a própria sessão: não existe parâmetro de usuário
  const before = userRow('davi@foto.test').photo_id;
  await pax2.upload(png(300, 300), 'image/png');
  await pax2.req('DELETE', '/api/me/photo');
  assert.equal(userRow('davi@foto.test').photo_id, before, 'foto do mototaxista intacta');
  for (const p of [`/api/users/${uid('davi@foto.test')}/photo`, `/api/me/photo?user=${uid('davi@foto.test')}`]) {
    const r = await fetch(base + p, { method: 'DELETE' });
    assert.ok([401, 404].includes(r.status), p);
  }
  assert.equal(userRow('davi@foto.test').photo_id, before);
  // de outro site não passa (proteção já existente contra requisição forjada)
  const forged = await fetch(base + '/api/me/photo', { method: 'DELETE', headers: { Origin: 'https://site-malicioso.example' } });
  assert.equal(forged.status, 403);
});

test('fotos antigas (base64 dentro do banco) vão para arquivos sem perder nada', () => {
  const id = uid('outro@foto.test');
  const legacy = `data:image/png;base64,${png(200, 200).toString('base64')}`;
  dbMod.db.prepare('UPDATE users SET photo = ?, photo_id = NULL WHERE id = ?').run(legacy, id);
  const broken = uid('outro.moto@foto.test');
  dbMod.db.prepare('UPDATE users SET photo = ?, photo_id = NULL WHERE id = ?').run('data:image/png;base64,AAAA', broken);
  const r = photos.migrateLegacyPhotos();
  assert.deepEqual(r, { moved: 1, kept: 1 });
  const row = userRow('outro@foto.test');
  assert.equal(row.photo, null);
  assert.ok(row.photo_id);
  assert.equal(filesOf('outro@foto.test').length, 1);
  // a que não passou na conferência continua no banco (nada apagado)
  assert.equal(userRow('outro.moto@foto.test').photo, 'data:image/png;base64,AAAA');
});

test('exclusão de conta (LGPD) apaga os arquivos de foto', async () => {
  const a = actor();
  await a.req('POST', '/api/auth/register', { role: 'passenger', accept_terms: true, name: 'Sai Daqui',
    phone: '(44) 90000-6161', email: 'sai@foto.test', password: 'senha12345' });
  assert.equal((await a.upload(png(300, 300), 'image/png')).status, 200);
  assert.equal(filesOf('sai@foto.test').length, 1);
  const files = photos.photoFilesOf(uid('sai@foto.test'));
  assert.equal(files.length, 1);
  assert.ok(fs.existsSync(files[0]));
  const an = await adm.req('POST', `/api/admin/users/${uid('sai@foto.test')}/anonymize`, { confirm: 'ANONIMIZAR' });
  assert.equal(an.status, 200, JSON.stringify(an.data));
  assert.ok(!fs.existsSync(files[0]), 'arquivo apagado');
  assert.equal((db.prepare('SELECT COUNT(*) c FROM profile_photos WHERE file_name = ?').get(path.basename(files[0])) as any).c, 0);
});
