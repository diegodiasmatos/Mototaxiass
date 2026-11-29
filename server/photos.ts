/**
 * Fotos de perfil de passageiros e mototaxistas.
 *
 * - O arquivo fica no volume de dados (<DATA_DIR>/photos/<usuário>/<id>.<ext>),
 *   fora da pasta pública. O banco guarda só a referência (profile_photos +
 *   users.photo_id).
 * - Só o próprio usuário troca ou remove a sua foto (as rotas usam a sessão,
 *   nunca um id vindo do cliente).
 * - O tipo real é conferido pelos bytes do arquivo (assinatura e dimensões),
 *   os metadados (EXIF com GPS, XMP, comentários) são retirados antes de gravar
 *   e a imagem é servida com nosniff + sandbox.
 * - Quem vê a foto: o dono, a central e quem divide uma corrida com ele
 *   (passageiro ↔ mototaxista; mototaxista aprovado vê o passageiro de uma
 *   corrida ainda aberta).
 * - Cada foto nova tem um id novo, então o endereço muda a cada troca e o
 *   cache antigo nunca é reaproveitado.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, getSettingNum } from './db.ts';
import { ApiError, dataDir, id, json, now, rateLimit, readRawBody } from './util.ts';
import { route, type Route, type SessionUser } from './router.ts';

export const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIN_DIM = 64, MAX_DIM = 8000, MAX_PIXELS = 40_000_000;

export function photoMaxBytes(): number {
  const mb = getSettingNum('profile_photo_max_mb');
  return Math.round((mb > 0 ? mb : 5) * 1024 * 1024);
}

/** Endereço da foto para o app (null = usar o avatar padrão). */
export function photoUrl(photoId: string | null | undefined): string | null {
  return photoId ? `/api/photos/${photoId}` : null;
}

// ---------------- conferência do arquivo ----------------

export interface ImageInfo { mime: string; width: number; height: number }

/** Identifica a imagem pelos bytes (não confia no nome nem no tipo declarado). */
export function sniffImage(b: Buffer): ImageInfo | null {
  if (b.length < 32) return null;
  // PNG: assinatura + IHDR
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (b.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
    return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  // JPEG: procura o quadro SOF com as dimensões
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { mime: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      if (m === 0xda || m === 0xd9) return null;
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') {
    const fourcc = b.subarray(12, 16).toString('latin1');
    if (fourcc === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) {
      return { mime: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    }
    if (fourcc === 'VP8L' && b[20] === 0x2f) {
      const v = b.readUInt32LE(21);
      return { mime: 'image/webp', width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 };
    }
    if (fourcc === 'VP8X') {
      return { mime: 'image/webp', width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
    }
  }
  return null;
}

/** Retira EXIF (inclui localização GPS), XMP, IPTC e comentários. A imagem em si não muda. */
export function stripMetadata(b: Buffer, mime: string): Buffer {
  if (mime === 'image/jpeg') {
    const out: Buffer[] = [b.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) throw new ApiError(400, 'Imagem JPEG corrompida.');
      const m = b[i + 1];
      if (m === 0xda) { out.push(b.subarray(i)); return Buffer.concat(out); }   // início dos dados da imagem
      const len = b.readUInt16BE(i + 2);
      const seg = b.subarray(i, i + 2 + len);
      // APP1 (EXIF/XMP), APP3–APP13 (IPTC/Photoshop…), APP15 e COM saem; APP0/APP2 (ICC)/APP14 ficam
      const drop = m === 0xe1 || (m >= 0xe3 && m <= 0xed) || m === 0xef || m === 0xfe;
      if (!drop) out.push(seg);
      i += 2 + len;
    }
    throw new ApiError(400, 'Imagem JPEG incompleta.');
  }
  if (mime === 'image/png') {
    const out: Buffer[] = [b.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= b.length) {
      const len = b.readUInt32BE(i);
      const type = b.subarray(i + 4, i + 8).toString('latin1');
      const end = i + 12 + len;
      if (end > b.length) throw new ApiError(400, 'Imagem PNG incompleta.');
      if (!['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'].includes(type)) out.push(b.subarray(i, end));
      i = end;
      if (type === 'IEND') return Buffer.concat(out);
    }
    throw new ApiError(400, 'Imagem PNG incompleta.');
  }
  // WebP
  const chunks: Buffer[] = [];
  let i = 12, vp8x: Buffer | null = null;
  while (i + 8 <= b.length) {
    const type = b.subarray(i, i + 4).toString('latin1');
    const len = b.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (i + 8 + len > b.length) throw new ApiError(400, 'Imagem WebP incompleta.');
    if (type !== 'EXIF' && type !== 'XMP ') {
      const c = Buffer.from(b.subarray(i, Math.min(end, b.length)));
      if (type === 'VP8X') vp8x = c;
      chunks.push(c);
    }
    i = end;
  }
  if (vp8x) vp8x[8] &= ~(0x08 | 0x04);   // avisa que não há mais EXIF nem XMP
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/** Confere tipo real, tamanho e dimensões. Devolve a imagem limpa, pronta para gravar. */
export function validatePhoto(buf: Buffer, declared?: string): { buf: Buffer; info: ImageInfo } {
  const max = photoMaxBytes();
  if (buf.length > max) throw new ApiError(413, `Foto muito grande. O máximo é ${Math.round(max / 1024 / 1024)} MB.`);
  if (buf.length < 32) throw new ApiError(400, 'Arquivo vazio ou corrompido.');
  const info = sniffImage(buf);
  if (!info) throw new ApiError(415, 'Formato não aceito. Envie uma foto JPG, PNG ou WebP.');
  if (declared && declared !== info.mime && !(declared === 'image/jpg' && info.mime === 'image/jpeg')) {
    throw new ApiError(415, 'O conteúdo do arquivo não corresponde ao formato informado.');
  }
  if (info.width < MIN_DIM || info.height < MIN_DIM) throw new ApiError(400, `Foto muito pequena (mínimo ${MIN_DIM}×${MIN_DIM} pixels).`);
  if (info.width > MAX_DIM || info.height > MAX_DIM || info.width * info.height > MAX_PIXELS) {
    throw new ApiError(400, 'Foto com resolução grande demais. Tire outra ou escolha uma imagem menor.');
  }
  return { buf: stripMetadata(buf, info.mime), info };
}

// ---------------- armazenamento ----------------

function photosRoot(): string {
  const d = path.join(dataDir(), 'photos');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}
function filePathOf(userId: string, fileName: string): string {
  return path.join(photosRoot(), userId.replace(/[^a-zA-Z0-9_-]/g, ''), fileName);
}

/** Apaga do disco e do banco as fotos do usuário que não estão em uso. */
function pruneUnused(userId: string): void {
  const cur = (db.prepare('SELECT photo_id FROM users WHERE id = ?').get(userId) as any)?.photo_id ?? null;
  const old = db.prepare('SELECT id, file_name FROM profile_photos WHERE user_id = ? AND id IS NOT ?')
    .all(userId, cur) as any[];
  for (const o of old) {
    // segurança extra: nenhuma conta aponta para ela
    const inUse = db.prepare('SELECT 1 FROM users WHERE photo_id = ?').get(o.id);
    if (inUse) continue;
    db.prepare('DELETE FROM profile_photos WHERE id = ?').run(o.id);
    try { fs.unlinkSync(filePathOf(userId, o.file_name)); } catch { /* já não existia */ }
  }
}

/** Grava a foto (já validada) e passa a usá-la no perfil. Mesma imagem = mesmo arquivo. */
export function setProfilePhoto(userId: string, raw: Buffer, declared?: string): { photo_id: string; url: string; info: ImageInfo; reused: boolean } {
  const { buf, info } = validatePhoto(raw, declared);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const same = db.prepare('SELECT id, file_name FROM profile_photos WHERE user_id = ? AND sha256 = ?').get(userId, sha) as any;
  if (same && fs.existsSync(filePathOf(userId, same.file_name))) {
    db.prepare('UPDATE users SET photo_id = ? WHERE id = ?').run(same.id, userId);
    pruneUnused(userId);
    return { photo_id: same.id, url: photoUrl(same.id)!, info, reused: true };
  }
  const pid = id('ph');
  const fileName = `${pid}.${EXT[info.mime]}`;
  const file = filePathOf(userId, fileName);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // grava num temporário e renomeia: nunca fica um arquivo pela metade
  fs.writeFileSync(file + '.tmp', buf, { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(`INSERT INTO profile_photos (id, user_id, file_name, mime, bytes, width, height, sha256, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pid, userId, fileName, info.mime, buf.length, info.width, info.height, sha, now());
    db.prepare('UPDATE users SET photo_id = ? WHERE id = ?').run(pid, userId);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { }
    try { fs.unlinkSync(file); } catch { }
    throw e;
  }
  pruneUnused(userId);
  return { photo_id: pid, url: photoUrl(pid)!, info, reused: false };
}

/** Tira a foto do perfil (volta o avatar padrão) e apaga o arquivo. */
export function removeProfilePhoto(userId: string): boolean {
  const had = (db.prepare('SELECT photo_id FROM users WHERE id = ?').get(userId) as any)?.photo_id;
  db.prepare('UPDATE users SET photo_id = NULL WHERE id = ?').run(userId);
  pruneUnused(userId);
  return !!had;
}

/** Arquivos de foto de um usuário (para a exclusão de conta). */
export function photoFilesOf(userId: string): string[] {
  return (db.prepare('SELECT file_name FROM profile_photos WHERE user_id = ?').all(userId) as any[])
    .map(r => filePathOf(userId, r.file_name));
}

/** Data URL (cadastro antigo / PATCH /api/me) → arquivo. */
export function setProfilePhotoFromDataUrl(userId: string, dataUrl: string) {
  const m = /^data:(image\/[a-z]+);base64,([a-z0-9+/=\s]+)$/i.exec(dataUrl || '');
  if (!m) throw new ApiError(415, 'Formato não aceito. Envie uma foto JPG, PNG ou WebP.');
  return setProfilePhoto(userId, Buffer.from(m[2], 'base64'), m[1].toLowerCase());
}

/**
 * Fotos antigas, que ficavam como texto (base64) dentro de users.photo, vão
 * para arquivos. Roda na subida; o banco já tem a cópia de segurança da
 * migração. Foto que não passa na conferência fica onde está (não é apagada).
 */
export function migrateLegacyPhotos(): { moved: number; kept: number } {
  const rows = db.prepare(`SELECT id, photo FROM users WHERE photo LIKE 'data:%' AND photo_id IS NULL`).all() as any[];
  let moved = 0, kept = 0;
  for (const r of rows) {
    try {
      setProfilePhotoFromDataUrl(r.id, r.photo);
      db.prepare('UPDATE users SET photo = NULL WHERE id = ?').run(r.id);
      moved++;
    } catch (e: any) {
      kept++;
      console.error(`[fotos] foto antiga de ${r.id} não convertida: ${e?.message}`);
    }
  }
  if (rows.length) console.log(`[fotos] ${moved} foto(s) antiga(s) movida(s) para arquivos, ${kept} mantida(s).`);
  return { moved, kept };
}

// ---------------- quem pode ver ----------------

export function canViewPhoto(viewer: SessionUser, ownerId: string): boolean {
  if (viewer.id === ownerId || viewer.role === 'admin') return true;
  // dividem (ou dividiram) uma corrida
  const shared = db.prepare(`SELECT 1 FROM rides WHERE (passenger_id = ? AND driver_id = ?)
    OR (driver_id = ? AND passenger_id = ?) LIMIT 1`).get(viewer.id, ownerId, viewer.id, ownerId);
  if (shared) return true;
  // mototaxista aprovado vê o passageiro de uma corrida ainda aberta (oferta)
  if (viewer.role === 'driver') {
    const ok = db.prepare(`SELECT 1 FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.user_id = ? AND d.status = 'approved' AND u.blocked = 0`).get(viewer.id);
    if (ok && db.prepare(`SELECT 1 FROM rides WHERE passenger_id = ? AND status = 'requested' LIMIT 1`).get(ownerId)) return true;
  }
  return false;
}

/** Avisa quem está numa corrida em andamento com o usuário: a tela recarrega a foto nova. */
async function announceChange(userId: string): Promise<void> {
  try {
    const { sseSend } = await import('./notify.ts');
    const rides = db.prepare(`SELECT id, passenger_id, driver_id FROM rides
      WHERE (passenger_id = ? OR driver_id = ?) AND status IN ('requested','accepted','in_progress','awaiting_confirmation')`)
      .all(userId, userId) as any[];
    for (const r of rides) {
      const other = r.passenger_id === userId ? r.driver_id : r.passenger_id;
      if (other) sseSend(other, 'ride_update', { id: r.id });
      sseSend(userId, 'ride_update', { id: r.id });
    }
  } catch (e: any) { console.error('[fotos] aviso de troca:', e?.message); }
}

/** Depois de trocar/remover: as telas de corrida abertas recarregam a foto. */
export function afterPhotoChange(userId: string, _what?: string): void {
  void announceChange(userId);
}

// ---------------- rotas ----------------

export const photoRoutes: Route[] = [

  /** Envio da foto: corpo = bytes da imagem (Content-Type image/jpeg, image/png ou image/webp). */
  route('PUT /api/me/photo', 'any', async ({ req, res, user }) => {
    if (!rateLimit(`photo:${user!.id}`, 20, 10 * 60_000)) throw new ApiError(429, 'Muitas trocas de foto seguidas. Aguarde alguns minutos.');
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (![...PHOTO_MIMES, 'image/jpg'].includes(ct as any)) {
      req.resume();
      throw new ApiError(415, 'Formato não aceito. Envie uma foto JPG, PNG ou WebP.');
    }
    const max = photoMaxBytes();
    let raw: Buffer;
    try { raw = await readRawBody(req, max); }
    catch (e: any) {
      if (e?.status === 413) throw new ApiError(413, `Foto muito grande. O máximo é ${Math.round(max / 1024 / 1024)} MB.`);
      throw e;
    }
    const r = setProfilePhoto(user!.id, raw, ct);
    if (!r.reused) afterPhotoChange(user!.id, 'Sua foto de perfil foi trocada');
    json(res, 200, { ok: true, photo: r.url, width: r.info.width, height: r.info.height });
  }),

  route('DELETE /api/me/photo', 'any', ({ res, user }) => {
    if (removeProfilePhoto(user!.id)) afterPhotoChange(user!.id, 'Sua foto de perfil foi removida');
    json(res, 200, { ok: true, photo: null });
  }),

  route('GET /api/photos/:id', 'any', ({ res, user, params }) => {
    const p = db.prepare('SELECT id, user_id, file_name, mime, bytes FROM profile_photos WHERE id = ?').get(params.id) as any;
    // sem permissão responde como "não encontrada": não revela se a foto existe
    if (!p || !canViewPhoto(user!, p.user_id)) throw new ApiError(404, 'Foto não encontrada.');
    const file = filePathOf(p.user_id, p.file_name);
    let body: Buffer;
    try { body = fs.readFileSync(file); } catch { throw new ApiError(404, 'Foto não encontrada.'); }
    res.writeHead(200, {
      'Content-Type': p.mime,
      'Content-Length': body.length,
      // o endereço muda a cada troca: pode guardar no aparelho, só para quem viu
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Disposition': 'inline',
    });
    res.end(body);
  }),
];

/** Primeiro nome e foto do passageiro, para a oferta de corrida ao mototaxista. */
export function offerPassenger(passengerId: string): { name: string; photo: string | null } {
  const p = db.prepare('SELECT name, photo_id FROM users WHERE id = ?').get(passengerId) as any;
  return { name: p?.name?.split(' ')[0] ?? 'Passageiro', photo: photoUrl(p?.photo_id) };
}
