/**
 * Cupons de desconto.
 *
 * Regra de dinheiro (combinada com a VAIRO): o cupom só reduz o que o
 * PASSAGEIRO paga. A corrida continua valendo o preço cheio (price_cents) e
 * a comissão e o ganho do mototaxista são calculados sobre ele — quem banca
 * o desconto é a VAIRO:
 *  - dinheiro: o parceiro recebe do passageiro o valor com desconto; a
 *    comissão que ele deveria cai no valor do cupom e, se o cupom for maior
 *    que a comissão, a VAIRO fica devendo a diferença (crédito no saldo);
 *  - Pix: o passageiro paga o valor com desconto e o parceiro recebe o
 *    repasse cheio.
 *
 * Uso: um registro por corrida (coupon_redemptions). Corrida cancelada não
 * conta como uso — o cupom volta a valer para a pessoa.
 */
import { db, audit, getSettingNum } from './db.ts';
import { ApiError, id, json, now, readBody } from './util.ts';
import { route, type Route } from './router.ts';

export interface Coupon {
  id: string; code: string; description: string | null;
  kind: 'percentual' | 'valor' | 'gratis';
  percent: number | null; amount_cents: number | null; max_discount_cents: number | null;
  min_price_cents: number | null; starts_at: number | null; ends_at: number | null;
  max_uses: number | null; max_per_user: number; first_ride_only: number; active: number;
  created_at: number; updated_at: number;
  /** cupom pessoal (Indique um amigo): só o dono usa */
  owner_user_id?: string | null; origin?: string;
}

export const normCode = (c: unknown) => String(c ?? '').trim().toUpperCase().replace(/\s+/g, '');
const CODE_RE = /^[A-Z0-9_-]{3,20}$/;
const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;

export function couponByCode(code: string): Coupon | null {
  return (db.prepare('SELECT * FROM coupons WHERE code = ?').get(normCode(code)) as any) ?? null;
}

/** Desconto que o cupom dá numa corrida deste preço (nunca maior que o preço). */
export function discountFor(c: Coupon, priceCents: number): number {
  let d = 0;
  if (c.kind === 'percentual') d = Math.floor((priceCents * (c.percent || 0)) / 100);
  else if (c.kind === 'valor') d = c.amount_cents || 0;
  else d = priceCents;                                           // grátis
  if (c.kind !== 'valor' && c.max_discount_cents) d = Math.min(d, c.max_discount_cents);
  return Math.max(0, Math.min(d, priceCents));
}

/** Usos que contam (corridas não canceladas). */
function usesTotal(couponId: string): number {
  return (db.prepare(`SELECT COUNT(*) c FROM coupon_redemptions cr JOIN rides r ON r.id = cr.ride_id
    WHERE cr.coupon_id = ? AND r.status <> 'cancelled'`).get(couponId) as any).c;
}
function usesBy(couponId: string, userId: string): number {
  return (db.prepare(`SELECT COUNT(*) c FROM coupon_redemptions cr JOIN rides r ON r.id = cr.ride_id
    WHERE cr.coupon_id = ? AND cr.user_id = ? AND r.status <> 'cancelled'`).get(couponId, userId) as any).c;
}

/**
 * O passageiro pode usar o cupom agora? Devolve o motivo quando não pode.
 * `priceCents` opcional: confere o preço mínimo.
 */
export function couponProblem(c: Coupon | null, userId: string, priceCents?: number, exceptRideId?: string): string | null {
  if (!c) return 'Cupom não encontrado. Confira o código.';
  if (c.owner_user_id && c.owner_user_id !== userId) return 'Cupom não encontrado. Confira o código.';
  const t = now();
  if (!c.active) return 'Este cupom não está ativo.';
  if (c.starts_at && t < c.starts_at) return `Este cupom vale a partir de ${new Date(c.starts_at).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}.`;
  if (c.ends_at && t > c.ends_at) return 'Este cupom expirou.';
  if (c.max_uses && usesTotal(c.id) >= c.max_uses) return 'Este cupom esgotou.';
  if (usesBy(c.id, userId) >= (c.max_per_user || 1)) return 'Você já usou este cupom.';
  if (c.first_ride_only) {
    // a corrida que está sendo criada agora não conta como "anterior"
    const done = db.prepare(`SELECT 1 FROM rides WHERE passenger_id = ? AND status <> 'cancelled' AND id <> ? LIMIT 1`)
      .get(userId, exceptRideId ?? '');
    if (done) return 'Este cupom é só para a primeira corrida.';
  }
  if (priceCents != null && c.min_price_cents && priceCents < c.min_price_cents) {
    return `Este cupom vale para corridas a partir de ${brl(c.min_price_cents)}.`;
  }
  return null;
}

/** Texto curto do benefício ("20% de desconto (até R$ 5,00)", "Corrida grátis"…). */
export function couponLabel(c: Coupon): string {
  if (c.kind === 'percentual') return `${c.percent}% de desconto${c.max_discount_cents ? ` (até ${brl(c.max_discount_cents)})` : ''}`;
  if (c.kind === 'valor') return `${brl(c.amount_cents || 0)} de desconto`;
  return `Corrida grátis${c.max_discount_cents ? ` (até ${brl(c.max_discount_cents)})` : ''}`;
}

/** O que o passageiro vê do cupom (sem dados internos). */
function publicView(c: Coupon, userId: string) {
  const problem = couponProblem(c, userId);
  return {
    id: c.id, code: c.code, description: c.description, label: couponLabel(c),
    kind: c.kind, percent: c.percent, amount_cents: c.amount_cents, max_discount_cents: c.max_discount_cents,
    min_price_cents: c.min_price_cents, ends_at: c.ends_at, first_ride_only: !!c.first_ride_only,
    usable: !problem, problem,
  };
}

/**
 * Reserva o cupom numa corrida (chamar DENTRO da transação que cria a
 * corrida). Lança ApiError se não puder usar. Devolve o desconto.
 */
export function applyCouponToRide(code: string, userId: string, rideId: string, priceCents: number): { couponId: string; discount: number } {
  const c = couponByCode(code);
  const problem = couponProblem(c, userId, priceCents, rideId);
  if (problem) throw Object.assign(new ApiError(409, problem), { code: 'cupom_invalido' });
  const discount = discountFor(c!, priceCents);
  if (discount <= 0) throw Object.assign(new ApiError(409, 'Este cupom não dá desconto nesta corrida.'), { code: 'cupom_invalido' });
  db.prepare(`INSERT INTO coupon_redemptions (id, coupon_id, user_id, ride_id, discount_cents, created_at)
    VALUES (?,?,?,?,?,?)`).run(id('cpr'), c!.id, userId, rideId, discount, now());
  return { couponId: c!.id, discount };
}

/** Valor que o passageiro paga (preço cheio menos o cupom). */
export const chargeOf = (r: any) => Math.max(0, (r.price_cents || 0) - (r.discount_cents || 0));

// ---------------------------------------------------------------
// Validação do cadastro (central)
// ---------------------------------------------------------------

const cents = (v: unknown, field: string, { min = 0, max = 100_000_00 } = {}): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) throw new ApiError(400, `Valor inválido em ${field}.`);
  return n;
};
const dateMs = (v: unknown, field: string): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Date.parse(String(v));
  if (!Number.isFinite(n)) throw new ApiError(400, `Data inválida em ${field}.`);
  return n;
};

function parseCoupon(b: any, existing?: Coupon) {
  const code = normCode(b.code ?? existing?.code);
  if (!CODE_RE.test(code)) throw new ApiError(400, 'Código: 3 a 20 letras, números, "-" ou "_", sem espaço.');
  const kind = (b.kind ?? existing?.kind) as Coupon['kind'];
  if (!['percentual', 'valor', 'gratis'].includes(kind)) throw new ApiError(400, 'Tipo de cupom inválido.');
  const percent = kind === 'percentual' ? Number(b.percent ?? existing?.percent) : null;
  if (kind === 'percentual' && (!Number.isFinite(percent) || percent! < 1 || percent! > 100)) {
    throw new ApiError(400, 'Percentual de 1 a 100.');
  }
  const amount = kind === 'valor' ? cents(b.amount_cents ?? existing?.amount_cents, 'valor do desconto', { min: 1 }) : null;
  if (kind === 'valor' && !amount) throw new ApiError(400, 'Informe o valor do desconto.');
  const maxDiscount = kind === 'valor' ? null : cents(b.max_discount_cents === undefined ? existing?.max_discount_cents : b.max_discount_cents, 'desconto máximo', { min: 1 });
  const starts = dateMs(b.starts_at === undefined ? existing?.starts_at : b.starts_at, 'início');
  const ends = dateMs(b.ends_at === undefined ? existing?.ends_at : b.ends_at, 'fim');
  if (starts && ends && ends <= starts) throw new ApiError(400, 'O fim precisa ser depois do início.');
  const maxUses = cents(b.max_uses === undefined ? existing?.max_uses : b.max_uses, 'limite de usos', { min: 1, max: 1_000_000 });
  const perUser = cents(b.max_per_user ?? existing?.max_per_user ?? 1, 'usos por pessoa', { min: 1, max: 1000 }) || 1;
  const description = String(b.description ?? existing?.description ?? '').trim().slice(0, 140) || null;
  return {
    code, kind, percent, amount_cents: amount, max_discount_cents: maxDiscount,
    min_price_cents: cents(b.min_price_cents === undefined ? existing?.min_price_cents : b.min_price_cents, 'preço mínimo'),
    starts_at: starts, ends_at: ends, max_uses: maxUses, max_per_user: perUser,
    first_ride_only: (b.first_ride_only ?? existing?.first_ride_only) ? 1 : 0,
    active: (b.active ?? existing?.active ?? 1) ? 1 : 0,
    description,
  };
}

function adminView(c: Coupon) {
  const st = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(cr.discount_cents),0) total,
      SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) done,
      COALESCE(SUM(CASE WHEN r.status = 'completed' THEN cr.discount_cents ELSE 0 END),0) done_total
    FROM coupon_redemptions cr JOIN rides r ON r.id = cr.ride_id
    WHERE cr.coupon_id = ? AND r.status <> 'cancelled'`).get(c.id) as any;
  const t = now();
  const state = !c.active ? 'desativado' : c.ends_at && t > c.ends_at ? 'expirado'
    : c.starts_at && t < c.starts_at ? 'agendado' : c.max_uses && st.n >= c.max_uses ? 'esgotado' : 'ativo';
  return {
    ...c, first_ride_only: !!c.first_ride_only, active: !!c.active, label: couponLabel(c), state,
    uses: st.n, uses_completed: st.done || 0, discount_completed_cents: st.done_total,
    saved_by: (db.prepare('SELECT COUNT(*) c FROM passenger_coupons WHERE coupon_id = ?').get(c.id) as any).c,
  };
}

// ---------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------

export const couponRoutes: Route[] = [

  // ---------- passageiro ----------

  /** Cupons guardados na conta (com o que dá para usar agora). */
  route('GET /api/coupons', 'passenger', ({ res, user }) => {
    const rows = db.prepare(`SELECT c.* FROM passenger_coupons pc JOIN coupons c ON c.id = pc.coupon_id
      WHERE pc.user_id = ? ORDER BY pc.added_at DESC`).all(user!.id) as any[];
    json(res, 200, { coupons: rows.map(c => publicView(c, user!.id)) });
  }),

  /** Adiciona um cupom pelo código. */
  route('POST /api/coupons', 'passenger', async ({ req, res, user }) => {
    const b = await readBody(req);
    const code = normCode(b.code);
    if (!code) throw new ApiError(400, 'Digite o código do cupom.');
    const { rateLimit } = await import('./util.ts');
    if (!rateLimit(`cupom:${user!.id}`, 15, 10 * 60_000)) throw new ApiError(429, 'Muitas tentativas. Aguarde alguns minutos.');
    // código de indicação de um amigo (Indique um amigo)?
    const { linkReferral } = await import('./referrals.ts');
    const ref = linkReferral(user!.id, code);
    if (ref) { json(res, 201, { referral: true, message: ref.message }); return; }
    const c = couponByCode(code);
    const problem = couponProblem(c, user!.id);
    // cupom pessoal de outra pessoa responde igual a código inexistente
    if (problem) throw new ApiError(!c || (c.owner_user_id && c.owner_user_id !== user!.id) ? 404 : 409, problem);
    db.prepare(`INSERT INTO passenger_coupons (user_id, coupon_id, added_at) VALUES (?,?,?)
      ON CONFLICT(user_id, coupon_id) DO UPDATE SET added_at = excluded.added_at`).run(user!.id, c!.id, now());
    json(res, 201, { coupon: publicView(c!, user!.id) });
  }),

  route('DELETE /api/coupons/:id', 'passenger', ({ res, user, params }) => {
    db.prepare('DELETE FROM passenger_coupons WHERE user_id = ? AND coupon_id = ?').run(user!.id, params.id);
    json(res, 200, { ok: true });
  }),

  // ---------- central ----------

  route('GET /api/admin/coupons', 'admin', ({ res }) => {
    // os cupons pessoais do Indique um amigo aparecem na parte de indicações
    const rows = db.prepare(`SELECT * FROM coupons WHERE COALESCE(origin,'central') = 'central' ORDER BY created_at DESC`).all() as any[];
    const views = rows.map(adminView);
    const all = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(cr.discount_cents),0) total FROM coupon_redemptions cr
      JOIN rides r ON r.id = cr.ride_id WHERE r.status = 'completed'`).get() as any;
    json(res, 200, {
      commission_pct: getSettingNum('commission_pct'),
      coupons: views,
      totals: {
        active: views.filter(v => v.state === 'ativo').length,
        uses_completed: all.n,
        discount_completed_cents: all.total,
      },
    });
  }),

  route('POST /api/admin/coupons', 'admin', async ({ req, res, user }) => {
    const v = parseCoupon(await readBody(req));
    if (couponByCode(v.code)) throw new ApiError(409, `Já existe um cupom ${v.code}.`);
    const cid = id('cpn'), t = now();
    db.prepare(`INSERT INTO coupons (id, code, description, kind, percent, amount_cents, max_discount_cents,
      min_price_cents, starts_at, ends_at, max_uses, max_per_user, first_ride_only, active, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(cid, v.code, v.description, v.kind, v.percent, v.amount_cents, v.max_discount_cents, v.min_price_cents,
        v.starts_at, v.ends_at, v.max_uses, v.max_per_user, v.first_ride_only, v.active, user!.id, t, t);
    audit(user!.id, 'cupom_criado', 'coupon', cid, `${v.code}: ${couponLabel(v as any)}`);
    json(res, 201, { coupon: adminView(db.prepare('SELECT * FROM coupons WHERE id = ?').get(cid) as any) });
  }),

  route('PUT /api/admin/coupons/:id', 'admin', async ({ req, res, user, params }) => {
    const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(params.id) as Coupon | undefined;
    if (!c) throw new ApiError(404, 'Cupom não encontrado.');
    const v = parseCoupon(await readBody(req), c);
    if (v.code !== c.code) {
      if (couponByCode(v.code)) throw new ApiError(409, `Já existe um cupom ${v.code}.`);
      // código já usado em corridas não muda (fica rastreável)
      if ((db.prepare('SELECT COUNT(*) n FROM coupon_redemptions WHERE coupon_id = ?').get(c.id) as any).n) {
        throw new ApiError(409, 'Este cupom já foi usado: o código não pode mudar. Crie outro cupom.');
      }
    }
    db.prepare(`UPDATE coupons SET code=?, description=?, kind=?, percent=?, amount_cents=?, max_discount_cents=?,
      min_price_cents=?, starts_at=?, ends_at=?, max_uses=?, max_per_user=?, first_ride_only=?, active=?, updated_at=?
      WHERE id = ?`).run(v.code, v.description, v.kind, v.percent, v.amount_cents, v.max_discount_cents, v.min_price_cents,
      v.starts_at, v.ends_at, v.max_uses, v.max_per_user, v.first_ride_only, v.active, now(), c.id);
    audit(user!.id, 'cupom_editado', 'coupon', c.id, `${v.code}: ${couponLabel(v as any)}${v.active ? '' : ' (desativado)'}`);
    json(res, 200, { coupon: adminView(db.prepare('SELECT * FROM coupons WHERE id = ?').get(c.id) as any) });
  }),

  /** Ativar / desativar. Desativado não vale em corridas novas (as já pedidas seguem). */
  route('POST /api/admin/coupons/:id/active', 'admin', async ({ req, res, user, params }) => {
    const b = await readBody(req);
    const c = db.prepare('SELECT * FROM coupons WHERE id = ?').get(params.id) as Coupon | undefined;
    if (!c) throw new ApiError(404, 'Cupom não encontrado.');
    const active = b.active ? 1 : 0;
    db.prepare('UPDATE coupons SET active = ?, updated_at = ? WHERE id = ?').run(active, now(), c.id);
    audit(user!.id, active ? 'cupom_ativado' : 'cupom_desativado', 'coupon', c.id, c.code);
    json(res, 200, { coupon: adminView({ ...c, active }) });
  }),

  /** Corridas que usaram o cupom. */
  route('GET /api/admin/coupons/:id/uses', 'admin', ({ res, params }) => {
    const uses = db.prepare(`SELECT cr.ride_id, cr.discount_cents, cr.created_at, r.status, r.price_cents,
        r.payment_method, u.name passenger_name, du.name driver_name
      FROM coupon_redemptions cr JOIN rides r ON r.id = cr.ride_id JOIN users u ON u.id = cr.user_id
      LEFT JOIN users du ON du.id = r.driver_id
      WHERE cr.coupon_id = ? ORDER BY cr.created_at DESC LIMIT 200`).all(params.id);
    json(res, 200, { uses });
  }),
];
