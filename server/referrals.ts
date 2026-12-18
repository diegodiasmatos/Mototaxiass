/**
 * Indique um amigo.
 *
 *  - Cada passageiro tem um código pessoal (ex.: MARIA4K7).
 *  - O amigo digita o código em Perfil → Cupons (mesmo campo dos cupons):
 *    fica registrado quem indicou quem — essa é a PROVA da indicação.
 *  - O amigo ganha (opcional) um desconto na 1ª corrida.
 *  - Quando o amigo CONCLUI a primeira corrida (com mototaxista, de
 *    verdade), quem indicou ganha um cupom pessoal de corrida grátis até
 *    `referral_reward_cents` (padrão R$ 10).
 *
 * Contra fraude: não indica a si mesmo nem conta com o mesmo telefone; uma
 * indicação por conta; só conta nova (sem corrida); prêmio só depois da
 * corrida concluída; limite de prêmios por mês; a central vê e cancela.
 */
import { db, audit, getSetting, getSettingNum } from './db.ts';
import { ApiError, id, json, now, readBody } from './util.ts';
import { route, type Route } from './router.ts';
import { notify } from './notify.ts';

const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
export const referralEnabled = () => getSetting('referral_enabled') !== '0';
const digitsOf = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-11);
const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';     // sem 0/O e 1/I (não confunde)

/** Código pessoal do passageiro (criado na primeira vez). */
export function referralCodeOf(userId: string): string {
  const u = db.prepare('SELECT name, referral_code FROM users WHERE id = ?').get(userId) as any;
  if (!u) throw new ApiError(404, 'Conta não encontrada.');
  if (u.referral_code) return u.referral_code;
  const first = String(u.name || 'VAIRO').trim().split(/\s+/)[0].normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 6) || 'VAIRO';
  for (let i = 0; i < 20; i++) {
    let tail = '';
    for (let k = 0; k < 3; k++) tail += ALNUM[Math.floor(Math.random() * ALNUM.length)];
    const code = first + tail;
    const taken = db.prepare('SELECT 1 FROM users WHERE referral_code = ?').get(code)
      || db.prepare('SELECT 1 FROM coupons WHERE code = ?').get(code);
    if (taken) continue;
    const r = db.prepare('UPDATE users SET referral_code = ? WHERE id = ? AND referral_code IS NULL').run(code, userId);
    if (r.changes === 1) return code;
    return (db.prepare('SELECT referral_code FROM users WHERE id = ?').get(userId) as any).referral_code;
  }
  throw new ApiError(500, 'Não foi possível gerar o código. Tente de novo.');
}

/** Cria um cupom pessoal (só o dono usa) e já guarda na conta dele. */
function personalCoupon(ownerId: string, prefix: string, origin: string, kind: 'gratis' | 'valor', cents: number,
  description: string, firstRideOnly: boolean): string {
  let code = '';
  for (let i = 0; i < 20 && !code; i++) {
    let tail = '';
    for (let k = 0; k < 6; k++) tail += ALNUM[Math.floor(Math.random() * ALNUM.length)];
    const c = `${prefix}-${tail}`;
    if (!db.prepare('SELECT 1 FROM coupons WHERE code = ?').get(c)) code = c;
  }
  const cid = id('cpn'), t = now();
  db.prepare(`INSERT INTO coupons (id, code, description, kind, percent, amount_cents, max_discount_cents, min_price_cents,
      starts_at, ends_at, max_uses, max_per_user, first_ride_only, active, created_by, created_at, updated_at, owner_user_id, origin)
    VALUES (?,?,?,?,NULL,?,?,NULL,NULL,?,1,1,?,1,'sistema',?,?,?,?)`)
    .run(cid, code, description, kind, kind === 'valor' ? cents : null, kind === 'gratis' ? cents : null,
      t + 180 * 86400_000, firstRideOnly ? 1 : 0, t, t, ownerId, origin);
  db.prepare(`INSERT OR IGNORE INTO passenger_coupons (user_id, coupon_id, added_at) VALUES (?,?,?)`).run(ownerId, cid, t);
  return cid;
}

/**
 * O amigo digitou um código de indicação. Devolve null se o código não é
 * de indicação (aí o chamador trata como cupom comum).
 */
export function linkReferral(friendId: string, rawCode: string): { message: string } | null {
  const code = String(rawCode || '').trim().toUpperCase();
  const referrer = db.prepare(`SELECT id, name, phone, role FROM users WHERE referral_code = ?`).get(code) as any;
  if (!referrer) return null;
  if (!referralEnabled()) throw new ApiError(409, 'O programa Indique um amigo está pausado no momento.');
  if (referrer.id === friendId) throw new ApiError(409, 'Esse é o seu próprio código. Mande para um amigo! 😉');
  const friend = db.prepare('SELECT id, phone, role FROM users WHERE id = ?').get(friendId) as any;
  if (friend.role !== 'passenger' || referrer.role !== 'passenger') throw new ApiError(409, 'Código de indicação inválido.');
  if (db.prepare('SELECT 1 FROM referrals WHERE friend_id = ?').get(friendId)) {
    throw new ApiError(409, 'Sua conta já foi indicada por alguém. Cada pessoa só pode ser indicada uma vez.');
  }
  if (digitsOf(friend.phone) && digitsOf(friend.phone) === digitsOf(referrer.phone)) {
    throw new ApiError(409, 'Não é possível usar um código de indicação do mesmo telefone.');
  }
  // só conta nova: indicação é para quem ainda não andou com a VAIRO
  const rode = db.prepare(`SELECT 1 FROM rides WHERE passenger_id = ? AND status <> 'cancelled' LIMIT 1`).get(friendId);
  if (rode) throw new ApiError(409, 'O código de indicação vale só para quem ainda não fez corrida na VAIRO.');

  const friendCents = Math.max(0, Math.round(getSettingNum('referral_friend_cents')));
  db.exec('BEGIN IMMEDIATE');
  try {
    let friendCoupon: string | null = null;
    if (friendCents > 0) {
      friendCoupon = personalCoupon(friendId, 'AMIGO', 'indicacao_amigo', 'valor', friendCents,
        `Indicação de ${String(referrer.name).split(' ')[0]}: ${brl(friendCents)} na 1ª corrida`, true);
    }
    db.prepare(`INSERT INTO referrals (id, referrer_id, friend_id, code, status, friend_coupon_id, created_at)
      VALUES (?,?,?,?, 'pendente', ?, ?)`).run(id('ref'), referrer.id, friendId, code, friendCoupon, now());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const first = String(referrer.name || '').split(' ')[0] || 'seu amigo';
  return {
    message: friendCents > 0
      ? `Indicação de ${first} registrada! 🎉 Você ganhou ${brl(friendCents)} de desconto na sua primeira corrida.`
      : `Indicação de ${first} registrada! 🎉`,
  };
}

/** Chamado quando uma corrida é concluída: premia quem indicou (1ª corrida do amigo). */
export function onRideCompletedReferral(rideId: string): void {
  try {
    const r = db.prepare('SELECT id, passenger_id, driver_id, status FROM rides WHERE id = ?').get(rideId) as any;
    if (!r || r.status !== 'completed' || !r.driver_id) return;
    const ref = db.prepare(`SELECT * FROM referrals WHERE friend_id = ? AND status = 'pendente'`).get(r.passenger_id) as any;
    if (!ref) return;
    // trava: prêmios por mês para a mesma pessoa
    const max = Math.max(0, Math.round(getSettingNum('referral_max_month')));
    const monthAgo = now() - 30 * 86400_000;
    const got = (db.prepare(`SELECT COUNT(*) c FROM referrals WHERE referrer_id = ? AND status = 'premiada' AND rewarded_at > ?`)
      .get(ref.referrer_id, monthAgo) as any).c;
    if (max && got >= max) return;                     // fica pendente; a central pode ver
    const reward = Math.max(0, Math.round(getSettingNum('referral_reward_cents')));
    if (!reward || !referralEnabled()) return;
    const friend = db.prepare('SELECT name FROM users WHERE id = ?').get(r.passenger_id) as any;
    const friendFirst = String(friend?.name || 'Seu amigo').split(' ')[0];
    db.exec('BEGIN IMMEDIATE');
    let cid = '';
    try {
      const claim = db.prepare(`UPDATE referrals SET status = 'premiada', rewarded_at = ?, reward_ride_id = ?
        WHERE id = ? AND status = 'pendente'`).run(now(), rideId, ref.id);
      if (claim.changes !== 1) { db.exec('ROLLBACK'); return; }
      cid = personalCoupon(ref.referrer_id, 'PREMIO', 'indicacao_premio', 'gratis', reward,
        `Prêmio por indicar ${friendFirst}: corrida grátis até ${brl(reward)}`, false);
      db.prepare('UPDATE referrals SET reward_coupon_id = ? WHERE id = ?').run(cid, ref.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    notify(ref.referrer_id, 'referral_reward', '🎁 Você ganhou uma corrida grátis!', {
      body: `${friendFirst} fez a primeira corrida com a VAIRO pela sua indicação. Seu cupom de corrida grátis até ${brl(reward)} já está em Perfil → Cupons.`,
      url: '/#perfil', push: true,
    });
  } catch (e: any) {
    console.error('[indicação] prêmio:', e?.message || e);
  }
}

export const referralRoutes: Route[] = [

  /** Meu código e minhas indicações. */
  route('GET /api/referral', 'passenger', ({ res, user }) => {
    const rows = db.prepare(`SELECT r.status, r.created_at, r.rewarded_at, u.name FROM referrals r JOIN users u ON u.id = r.friend_id
      WHERE r.referrer_id = ? ORDER BY r.created_at DESC LIMIT 50`).all(user!.id) as any[];
    json(res, 200, {
      enabled: referralEnabled(),
      code: referralEnabled() ? referralCodeOf(user!.id) : null,
      reward_cents: getSettingNum('referral_reward_cents'),
      friend_cents: getSettingNum('referral_friend_cents'),
      friends: rows.map(r => ({ name: String(r.name || '').split(' ')[0], status: r.status, created_at: r.created_at, rewarded_at: r.rewarded_at })),
    });
  }),

  // ---------- central ----------

  route('GET /api/admin/referrals', 'admin', ({ res }) => {
    const rows = db.prepare(`SELECT r.*, ru.name referrer_name, ru.phone referrer_phone, fu.name friend_name, fu.phone friend_phone,
        fu.created_at friend_created_at, rc.code reward_code,
        (SELECT COUNT(*) FROM coupon_redemptions cr JOIN rides x ON x.id = cr.ride_id WHERE cr.coupon_id = r.reward_coupon_id AND x.status = 'completed') reward_used
      FROM referrals r JOIN users ru ON ru.id = r.referrer_id JOIN users fu ON fu.id = r.friend_id
      LEFT JOIN coupons rc ON rc.id = r.reward_coupon_id
      ORDER BY r.created_at DESC LIMIT 300`).all();
    const c = (st: string) => (db.prepare('SELECT COUNT(*) c FROM referrals WHERE status = ?').get(st) as any).c;
    json(res, 200, {
      settings: {
        referral_enabled: getSetting('referral_enabled') || '1',
        referral_reward_cents: getSettingNum('referral_reward_cents'),
        referral_friend_cents: getSettingNum('referral_friend_cents'),
        referral_max_month: getSettingNum('referral_max_month'),
      },
      totals: { pendente: c('pendente'), premiada: c('premiada'), cancelada: c('cancelada') },
      referrals: rows,
    });
  }),

  route('PUT /api/admin/referrals/settings', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const { setSetting } = await import('./db.ts');
    const changed: string[] = [];
    const num = (k: string, min: number, max: number) => {
      if (b[k] === undefined) return;
      const n = Math.round(Number(b[k]));
      if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(400, `Valor inválido em ${k}.`);
      setSetting(k, String(n)); changed.push(`${k}=${n}`);
    };
    if (b.referral_enabled !== undefined) { setSetting('referral_enabled', b.referral_enabled ? '1' : '0'); changed.push(`ativo=${b.referral_enabled ? 1 : 0}`); }
    num('referral_reward_cents', 0, 100_00);
    num('referral_friend_cents', 0, 100_00);
    num('referral_max_month', 0, 1000);
    if (changed.length) audit(user!.id, 'indicacao_config', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true });
  }),

  /** Cancela uma indicação suspeita (e o prêmio, se ainda não foi usado). */
  route('POST /api/admin/referrals/:id/cancel', 'admin', async ({ req, res, user, params }) => {
    const b = await readBody(req);
    const r = db.prepare('SELECT * FROM referrals WHERE id = ?').get(params.id) as any;
    if (!r) throw new ApiError(404, 'Indicação não encontrada.');
    if (r.status === 'cancelada') { json(res, 200, { ok: true }); return; }
    const reason = String(b.reason || '').trim().slice(0, 200) || 'cancelada pela central';
    db.prepare(`UPDATE referrals SET status = 'cancelada', cancelled_at = ?, cancel_reason = ? WHERE id = ?`).run(now(), reason, r.id);
    for (const cid of [r.reward_coupon_id, r.friend_coupon_id].filter(Boolean)) {
      db.prepare('UPDATE coupons SET active = 0, updated_at = ? WHERE id = ?').run(now(), cid);
    }
    audit(user!.id, 'indicacao_cancelada', 'referral', r.id, reason);
    json(res, 200, { ok: true });
  }),
];
