import {
  db, getSettingNum, getSetting, setSetting, audit,
  getCredential, setCredential, credentialSource,
} from './db.ts';
import {
  ApiError, id, now, json, readBody, reqStr, reqNum, signedDocUrl, maskSecret,
} from './util.ts';
import { route, type Route } from './router.ts';
import { getFare, allFares, computePriceCents, splitCommission, applySurcharge, nightRule, parseHHMM } from './fares.ts';
import { eligibleDrivers, finalizeRide, getRide, rideEvent, cancelRide, ridePaymentOk } from './rides.ts';
import { notify, notifyAdmins, sseSend } from './notify.ts';
import {
  driverBalance, ledger, tx, getPaymentByRide, refundPayment, syncPayment,
  isTestMode, providerName, splitAvailable, testPaymentsBlocked,
} from './payments.ts';
import { photoUrl } from './photos.ts';

const CREDENTIAL_KEYS = [
  'MP_ACCESS_TOKEN', 'MP_PUBLIC_KEY', 'MP_WEBHOOK_SECRET',
  'MP_CLIENT_ID', 'MP_CLIENT_SECRET', 'PUBLIC_URL',
] as const;

const MAPS_CREDENTIAL_KEYS = [
  'GOOGLE_MAPS_BROWSER_KEY', 'GOOGLE_MAPS_SERVER_KEY',
  'MAPBOX_PUBLIC_TOKEN', 'MAPBOX_SERVER_TOKEN', 'GOOGLE_GEOCODING_KEY',
] as const;
const MAPS_PROVIDERS = ['auto', 'google', 'mapbox', 'osm'];

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const adminRoutes: Route[] = [

  route('GET /api/admin/dashboard', 'admin', ({ res }) => {
    const c = (sql: string, ...args: any[]) => (db.prepare(sql).get(...args) as any);
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const fresh = now() - getSettingNum('loc_fresh_s') * 1000;

    const totals = {
      passengers: c(`SELECT COUNT(*) v FROM users WHERE role='passenger'`).v,
      drivers: c(`SELECT COUNT(*) v FROM drivers`).v,
      drivers_approved: c(`SELECT COUNT(*) v FROM drivers WHERE status='approved'`).v,
      drivers_pending: c(`SELECT COUNT(*) v FROM drivers WHERE status='pending'`).v,
      drivers_rejected: c(`SELECT COUNT(*) v FROM drivers WHERE status IN ('rejected','correction')`).v,
      drivers_online: c(`SELECT COUNT(*) v FROM drivers d JOIN users u ON u.id=d.user_id
        WHERE d.status='approved' AND d.online=1 AND u.blocked=0 AND d.last_loc_at > ?`, fresh).v,
      drivers_available: eligibleDrivers().length,
      drivers_on_ride: c(`SELECT COUNT(DISTINCT driver_id) v FROM rides
        WHERE status IN ('accepted','in_progress') AND driver_id IS NOT NULL`).v,
      rides_today: c(`SELECT COUNT(*) v FROM rides WHERE requested_at >= ?`, dayStart.getTime()).v,
      rides_today_completed: c(`SELECT COUNT(*) v FROM rides
        WHERE status='completed' AND completed_at >= ?`, dayStart.getTime()).v,
      rides_today_cancelled: c(`SELECT COUNT(*) v FROM rides
        WHERE status='cancelled' AND cancelled_at >= ?`, dayStart.getTime()).v,
      rides_active: c(`SELECT COUNT(*) v FROM rides
        WHERE status IN ('requested','accepted','in_progress','awaiting_confirmation')`).v,
      rides_awaiting_payment: c(`SELECT COUNT(*) v FROM rides WHERE status='pending_payment'`).v,
      rides_completed: c(`SELECT COUNT(*) v FROM rides WHERE status='completed'`).v,
      rides_cancelled: c(`SELECT COUNT(*) v FROM rides WHERE status='cancelled'`).v,
      rides_disputed: c(`SELECT COUNT(*) v FROM rides WHERE status='disputed'`).v,
      issues_open: c(`SELECT COUNT(*) v FROM ride_issues WHERE status IN ('aberta','em_analise')`).v,
      gross_cents: c(`SELECT COALESCE(SUM(price_cents),0) v FROM rides WHERE status='completed'`).v,
      commission_cents: c(`SELECT COALESCE(SUM(commission_cents),0) v FROM rides WHERE status='completed'`).v,
      drivers_cents: c(`SELECT COALESCE(SUM(driver_cents),0) v FROM rides WHERE status='completed'`).v,
      // mesmo cálculo da carteira: saldo de cada parceiro (saques reservados já descontados)
      payout_pending_cents: (db.prepare(`SELECT user_id FROM drivers WHERE status = 'approved'`).all() as any[])
        .reduce((s, d) => s + Math.max(0, driverBalance(d.user_id).pending_cents), 0),
      test_mode: isTestMode(),
      test_blocked: testPaymentsBlocked(),
      provider: providerName(),
    };

    // série dos últimos 14 dias
    const since = dayStart.getTime() - 13 * 86400_000;
    const rows = db.prepare(`SELECT requested_at, status, price_cents, commission_cents
      FROM rides WHERE requested_at >= ?`).all(since) as any[];
    const series: Record<string, { rides: number; completed: number; gross: number; commission: number }> = {};
    for (let i = 0; i < 14; i++) series[dayKey(since + i * 86400_000)] = { rides: 0, completed: 0, gross: 0, commission: 0 };
    for (const r of rows) {
      const k = dayKey(r.requested_at);
      if (!series[k]) continue;
      series[k].rides++;
      if (r.status === 'completed') {
        series[k].completed++;
        series[k].gross += r.price_cents;
        series[k].commission += r.commission_cents ?? 0;
      }
    }
    json(res, 200, { totals, series });
  }),

  // ---------- mototaxistas ----------
  route('GET /api/admin/drivers', 'admin', ({ res, query }) => {
    const status = query.get('status');
    const where = status ? 'WHERE d.status = ?' : '';
    const rows = db.prepare(`
      SELECT d.*, u.name, u.email, u.phone, u.cpf, u.blocked, u.blocked_reason, u.created_at
      FROM drivers d JOIN users u ON u.id = d.user_id ${where}
      ORDER BY d.submitted_at DESC LIMIT 200`)
      .all(...(status ? [status] : [])) as any[];
    json(res, 200, {
      drivers: rows.map(d => ({
        ...d,
        rating: d.rating_count ? Math.round(d.rating_sum / d.rating_count * 10) / 10 : null,
      })),
    });
  }),

  route('GET /api/admin/drivers/:id', 'admin', ({ res, params }) => {
    const d = db.prepare(`SELECT d.*, u.name, u.email, u.phone, u.cpf, u.photo_id, u.blocked,
      u.blocked_reason, u.created_at FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.user_id = ?`).get(params.id) as any;
    if (!d) throw new ApiError(404, 'Mototaxista não encontrado.');
    const docs = db.prepare('SELECT id, kind, mime, size, uploaded_at FROM driver_documents WHERE driver_id = ?')
      .all(params.id) as any[];
    const rides = db.prepare(`SELECT id, status, origin_text, dest_text, price_cents, requested_at
      FROM rides WHERE driver_id = ? ORDER BY requested_at DESC LIMIT 20`).all(params.id);
    const ratings = db.prepare(`SELECT stars, comment, created_at FROM ratings
      WHERE driver_id = ? ORDER BY created_at DESC LIMIT 20`).all(params.id);
    json(res, 200, {
      driver: { ...d, photo: photoUrl(d.photo_id), rating: d.rating_count ? Math.round(d.rating_sum / d.rating_count * 10) / 10 : null },
      // links temporários assinados (10 min) — documentos nunca ficam públicos
      documents: docs.map(doc => ({ ...doc, url: signedDocUrl(doc.id) })),
      rides, ratings,
    });
  }),

  route('POST /api/admin/drivers/:id/review', 'admin', async ({ req, res, user, params }) => {
    const d = db.prepare('SELECT * FROM drivers WHERE user_id = ?').get(params.id) as any;
    if (!d) throw new ApiError(404, 'Mototaxista não encontrado.');
    const b = await readBody(req);
    const action = reqStr(b.action, 'ação', 20);
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 500) : '';
    const map: Record<string, string> = { approve: 'approved', reject: 'rejected', correction: 'correction' };
    const status = map[action];
    if (!status) throw new ApiError(400, 'Ação inválida (approve, reject ou correction).');
    if ((status === 'rejected' || status === 'correction') && !reason) {
      throw new ApiError(400, 'Informe o motivo para o candidato.');
    }
    db.prepare(`UPDATE drivers SET status = ?, reviewed_at = ?, reviewed_by = ?,
      review_reason = ?, online = 0 WHERE user_id = ?`)
      .run(status, now(), user!.id, reason || null, params.id);
    audit(user!.id, `driver_${action}`, 'driver', params.id, reason);

    const titles: Record<string, [string, string]> = {
      approved: ['Cadastro aprovado! 🎉', 'Você já pode ficar online e receber corridas.'],
      rejected: ['Cadastro não aprovado', `Motivo: ${reason}`],
      correction: ['Correção necessária no cadastro', `Reenvie seus documentos. Motivo: ${reason}`],
    };
    notify(params.id, `application_${status}`, titles[status][0], titles[status][1]);
    json(res, 200, { ok: true, status });
  }),

  // ---------- usuários (bloqueio) ----------
  route('POST /api/admin/users/:id/block', 'admin', async ({ req, res, user, params }) => {
    const target = db.prepare('SELECT id, role, blocked FROM users WHERE id = ?').get(params.id) as any;
    if (!target) throw new ApiError(404, 'Usuário não encontrado.');
    if (target.role === 'admin') throw new ApiError(403, 'Não é possível bloquear administradores.');
    const b = await readBody(req);
    const blocked = b.blocked ? 1 : 0;
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 300) : '';
    if (blocked && !reason) throw new ApiError(400, 'Informe o motivo do bloqueio.');
    db.prepare('UPDATE users SET blocked = ?, blocked_reason = ? WHERE id = ?')
      .run(blocked, blocked ? reason : null, params.id);
    if (blocked) {
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(params.id);
      db.prepare('UPDATE drivers SET online = 0 WHERE user_id = ?').run(params.id);
    }
    if (!blocked && target.blocked) {
      notify(params.id, 'account_reactivated', 'Sua conta foi reativada', 'Você já pode entrar e usar a VAIRO normalmente.');
    }
    audit(user!.id, blocked ? 'user_block' : 'user_unblock', 'user', params.id, reason);
    json(res, 200, { ok: true });
  }),

  route('GET /api/admin/passengers', 'admin', ({ res, query }) => {
    const q = (query.get('q') || '').trim();
    const rows = db.prepare(`SELECT u.id, u.name, u.email, u.phone, u.blocked, u.blocked_reason,
        u.created_at,
        (SELECT COUNT(*) FROM rides r WHERE r.passenger_id = u.id) rides_count,
        (SELECT COUNT(*) FROM rides r WHERE r.passenger_id = u.id AND r.status='cancelled'
          AND r.cancelled_by='passenger') cancels_count
      FROM users u WHERE u.role = 'passenger' ${q ? 'AND (u.name LIKE ? OR u.email LIKE ?)' : ''}
      ORDER BY u.created_at DESC LIMIT 200`)
      .all(...(q ? [`%${q}%`, `%${q}%`] : [])) as any[];
    json(res, 200, { passengers: rows });
  }),

  // ---------- corridas ----------
  route('GET /api/admin/rides', 'admin', ({ res, query }) => {
    const status = query.get('status');
    const where = status ? 'WHERE r.status = ?' : '';
    const rows = db.prepare(`SELECT r.*,
        p.name passenger_name, du.name driver_name
      FROM rides r
      JOIN users p ON p.id = r.passenger_id
      LEFT JOIN users du ON du.id = r.driver_id
      ${where} ORDER BY r.requested_at DESC LIMIT 200`)
      .all(...(status ? [status] : [])) as any[];
    json(res, 200, { rides: rows });
  }),

  route('GET /api/admin/rides/:id', 'admin', ({ res, params }) => {
    const r = db.prepare(`SELECT r.*, p.name passenger_name, p.email passenger_email,
        du.name driver_name FROM rides r
      JOIN users p ON p.id = r.passenger_id
      LEFT JOIN users du ON du.id = r.driver_id WHERE r.id = ?`).get(params.id) as any;
    if (!r) throw new ApiError(404, 'Corrida não encontrada.');
    const events = db.prepare('SELECT * FROM ride_events WHERE ride_id = ? ORDER BY at').all(params.id);
    const locations = db.prepare(`SELECT who, lat, lng, at FROM ride_locations
      WHERE ride_id = ? ORDER BY at DESC LIMIT 100`).all(params.id);
    const payment = db.prepare('SELECT * FROM payments WHERE ride_id = ?').get(params.id);
    json(res, 200, { ride: r, events, locations, payment });
  }),

  // ---------- configurações ----------
  route('GET /api/admin/settings', 'admin', ({ res }) => {
    const settings = Object.fromEntries(
      (db.prepare('SELECT key, value FROM app_settings').all() as any[]).map(r => [r.key, r.value]));
    json(res, 200, { settings, fares: allFares() });
  }),

  route('PUT /api/admin/settings', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const EDITABLE = ['city_name', 'center_lat', 'center_lng', 'coverage_radius_km',
      'dispatch_radius_km', 'commission_pct', 'quote_ttl_min', 'loc_fresh_s', 'request_timeout_min',
      // dados da empresa nos Termos e na Política de Privacidade
      'company_name', 'company_cnpj', 'company_address', 'company_contact', 'dpo_contact', 'legal_reviewed',
      'android_package', 'android_cert_fingerprints',
      'backup_keep', 'gps_retention_days', 'messages_retention_days', 'min_driver_age', 'min_cnh_years',
      'welcome_message', 'review_sla_hours',
      // apareciam na tela de configurações, mas o servidor não gravava
      'confirm_window_s', 'driver_debt_limit_cents', 'gps_max_accuracy_m',
      // tarifa noturna
      'night_fare_enabled', 'night_fare_pct', 'night_fare_start', 'night_fare_end',
      // foto de perfil
      'profile_photo_max_mb'];
    const RANGES: Record<string, [number, number]> = {
      confirm_window_s: [1, 120],
      driver_debt_limit_cents: [0, 10_000_000],
      gps_max_accuracy_m: [10, 5000],
      request_timeout_min: [0, 240],
      backup_keep: [1, 60],
      gps_retention_days: [0, 3650],
      messages_retention_days: [0, 3650],
      min_driver_age: [0, 99],
      min_cnh_years: [0, 50],
      night_fare_pct: [0, 200],
      profile_photo_max_mb: [1, 10],
    };
    // tarifa noturna: liga/desliga e horários no formato HH:MM (24 h)
    if (b.settings?.night_fare_enabled !== undefined) {
      b.settings.night_fare_enabled = b.settings.night_fare_enabled === true || b.settings.night_fare_enabled === '1' ? '1' : '0';
    }
    for (const k of ['night_fare_start', 'night_fare_end']) {
      if (b.settings?.[k] === undefined) continue;
      if (parseHHMM(String(b.settings[k])) == null) throw new ApiError(400, `Horário inválido em ${k} (use HH:MM, ex.: 21:00).`);
    }
    {
      const s = b.settings?.night_fare_start ?? getSetting('night_fare_start');
      const e = b.settings?.night_fare_end ?? getSetting('night_fare_end');
      if (s === e) throw new ApiError(400, 'O início e o fim da tarifa noturna não podem ser iguais.');
    }
    for (const [k, [min, max]] of Object.entries(RANGES)) {
      if (b.settings?.[k] === undefined) continue;
      const n = Number(b.settings[k]);
      if (!Number.isFinite(n) || n < min || n > max) {
        throw new ApiError(400, `Valor fora do intervalo em ${k} (${min} a ${max}).`);
      }
      b.settings[k] = String(Math.round(n));
    }
    const changed: string[] = [];
    for (const k of EDITABLE) {
      if (b.settings?.[k] === undefined) continue;
      const v = String(b.settings[k]).slice(0, 500);
      if (['center_lat', 'center_lng', 'coverage_radius_km', 'dispatch_radius_km',
        'commission_pct', 'quote_ttl_min', 'loc_fresh_s', 'review_sla_hours'].includes(k)
        && !Number.isFinite(Number(v))) {
        throw new ApiError(400, `Valor numérico inválido em ${k}.`);
      }
      if (k === 'commission_pct') {
        const n = Number(v);
        if (n < 0 || n > 50) throw new ApiError(400, 'Comissão deve estar entre 0% e 50%.');
      }
      setSetting(k, v);
      changed.push(`${k}=${v}`);
    }
    // tarifas: alterações preservam histórico e NÃO afetam corridas já criadas
    if (Array.isArray(b.fares)) {
      for (const f of b.fares) {
        const cur = getFare(reqStr(f.category, 'categoria', 20));
        const base = Math.round(reqNum(f.base_cents, 'tarifa base'));
        const included = Math.round(reqNum(f.included_m, 'metros inclusos'));
        const perKm = Math.round(reqNum(f.per_km_cents, 'valor por km'));
        if (base < 0 || perKm < 0 || included < 0 || base > 100_000 || perKm > 100_000) {
          throw new ApiError(400, 'Valores de tarifa fora do intervalo permitido.');
        }
        if (base === cur.base_cents && included === cur.included_m && perKm === cur.per_km_cents) continue;
        db.prepare(`INSERT INTO fare_history (category, base_cents, included_m, per_km_cents, changed_by, changed_at)
          VALUES (?,?,?,?,?,?)`)
          .run(cur.category, cur.base_cents, cur.included_m, cur.per_km_cents, user!.id, now());
        db.prepare(`UPDATE fare_settings SET base_cents = ?, included_m = ?, per_km_cents = ?, updated_at = ?
          WHERE category = ?`).run(base, included, perKm, now(), cur.category);
        changed.push(`fare:${cur.category}`);
      }
    }
    if (changed.length) audit(user!.id, 'settings_update', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true, changed });
  }),

  // ---------- calculadora ----------
  route('POST /api/admin/calc', 'admin', async ({ req, res }) => {
    const b = await readBody(req);
    const fare = getFare(reqStr(b.category, 'categoria', 20));
    const km = reqNum(b.distance_km, 'distância');
    if (km < 0 || km > 500) throw new ApiError(400, 'Distância inválida.');
    const normal = computePriceCents(fare, Math.round(km * 1000));
    const rule = nightRule();
    const night = b.night === true;              // simular a faixa noturna
    const p = applySurcharge(normal, night && rule.enabled ? rule.pct : 0);
    const split = splitCommission(p.price_cents);
    json(res, 200, { ...p, ...split, night_rule: rule });
  }),

  // ---------- financeiro ----------
  route('GET /api/admin/finance', 'admin', ({ res, query }) => {
    const days = Math.min(Number(query.get('days')) || 30, 365);
    const since = now() - days * 86400_000;
    const sum = (kind: string, from = 0) => (db.prepare(
      `SELECT COALESCE(SUM(amount_cents),0) v FROM financial_transactions
       WHERE kind = ? AND created_at >= ?`).get(kind, from) as any).v as number;

    const totals = {
      cobrado: sum('cobranca'), comissao: sum('comissao'),
      // crédito líquido dos parceiros (com estornos) e o que já saiu (repasses da central + saques pagos)
      repasse_devido: sum('repasse_devido') + sum('ajuste_repasse'),
      repasse_pago: sum('repasse_pago') + sum('saque_pago'),
      estornos: sum('estorno'), taxas_provedor: sum('taxa_provedor'),
      divida_motoboys: sum('divida_comissao') - sum('quitacao_divida') + sum('quitacao_estorno'),
    };
    const periodo = {
      cobrado: sum('cobranca', since), comissao: sum('comissao', since),
      repasse_devido: sum('repasse_devido', since), estornos: sum('estorno', since),
    };
    const porStatusPagamento = db.prepare(`SELECT status, COUNT(*) qtd,
        COALESCE(SUM(amount_cents),0) total FROM payments GROUP BY status`).all();
    const porMetodo = db.prepare(`SELECT method, COUNT(*) qtd,
        COALESCE(SUM(amount_cents),0) total FROM payments
        WHERE status IN ('pago','dinheiro_recebido') GROUP BY method`).all();

    // saldo por mototaxista (a repassar / dívida)
    const drivers = db.prepare(`SELECT d.user_id, u.name FROM drivers d
      JOIN users u ON u.id = d.user_id WHERE d.status = 'approved'`).all() as any[];
    const saldos = drivers.map(d => ({
      driver_id: d.user_id, name: d.name, ...driverBalance(d.user_id),
    })).filter(s => s.pending_cents !== 0 || s.debt_cents !== 0 || s.earned_cents !== 0);

    const transacoes = db.prepare(`SELECT f.*, u.name driver_name
      FROM financial_transactions f LEFT JOIN users u ON u.id = f.driver_id
      ORDER BY f.created_at DESC LIMIT 200`).all();

    json(res, 200, {
      totals, periodo, porStatusPagamento, porMetodo, saldos, transacoes,
      test_mode: isTestMode(), provider: providerName(), days,
    });
  }),

  route('GET /api/admin/payouts', 'admin', ({ res }) => {
    const rows = db.prepare(`SELECT p.*, u.name driver_name FROM payouts p
      JOIN users u ON u.id = p.driver_id ORDER BY p.created_at DESC LIMIT 200`).all();
    json(res, 200, { payouts: rows });
  }),

  /** Registra o repasse de um mototaxista (PIX manual nesta fase). */
  route('POST /api/admin/payouts', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const driverId = reqStr(b.driver_id, 'mototaxista', 60);
    const amount = Math.round(reqNum(b.amount_cents, 'valor'));
    if (amount <= 0) throw new ApiError(400, 'Valor do repasse deve ser maior que zero.');
    const pid = id('pyo');
    const t = now();
    // repasse feito por fora (Pix manual) e registrado aqui. Limite: o que o
    // parceiro pode sacar (saldo − comissão pendente), pela mesma regra da carteira.
    tx(() => {
      const bal = driverBalance(driverId);
      if (amount > bal.withdrawable_cents) {
        throw new ApiError(400,
          `Valor acima do disponível para repasse (${(bal.withdrawable_cents / 100).toFixed(2)}, já descontada a comissão pendente).`);
      }
      db.prepare(`INSERT INTO payouts (id, driver_id, origin, amount_cents, gross_cents, debt_cents, status, method,
          reference, note, created_by, created_at, paid_at, paid_by, updated_at)
        VALUES (?,?,'central',?,?,0,'pago',?,?,?,?,?,?,?,?)`)
        .run(pid, driverId, amount, amount,
          typeof b.method === 'string' ? b.method.slice(0, 30) : 'pix',
          typeof b.reference === 'string' ? b.reference.slice(0, 120) : null,
          typeof b.note === 'string' ? b.note.slice(0, 300) : null,
          user!.id, t, t, user!.id, t);
      ledger('repasse_pago', amount, {
        driverId, payoutId: pid, description: `Repasse registrado pelo administrador (${b.method || 'pix'})`,
      });
    });
    notify(driverId, 'payout', '💸 Repasse realizado',
      { body: `R$ ${(amount / 100).toFixed(2)} foram enviados para você.` });
    audit(user!.id, 'payout_create', 'driver', driverId, `${amount} centavos`);
    json(res, 201, { ok: true, id: pid });
  }),

  /** Quita a dívida de comissão das corridas em dinheiro. */
  route('POST /api/admin/drivers/:id/settle-debt', 'admin', async ({ req, res, user, params }) => {
    const b = await readBody(req);
    const bal = driverBalance(params.id);
    const amount = Math.round(reqNum(b.amount_cents, 'valor'));
    if (amount <= 0 || amount > bal.debt_cents) {
      throw new ApiError(400, `Informe um valor entre 1 e ${(bal.debt_cents / 100).toFixed(2)}.`);
    }
    ledger('quitacao_divida', amount, {
      driverId: params.id,
      description: typeof b.note === 'string' ? b.note.slice(0, 200) : 'Quitação registrada pelo administrador',
    });
    audit(user!.id, 'debt_settle', 'driver', params.id, `${amount} centavos`);
    notify(params.id, 'debt', 'Comissão quitada',
      { body: `Registramos R$ ${(amount / 100).toFixed(2)} de quitação. Obrigado!` });
    json(res, 200, { ok: true, balance: driverBalance(params.id) });
  }),

  /** Estorno manual de uma corrida (sempre registrado na auditoria). */
  /**
   * Confirmação de embarque pela central, para quando o passageiro não
   * consegue mostrar o código (celular sem bateria, sem internet). A central
   * deve falar com o passageiro antes. Fica registrado quem confirmou e o motivo.
   */
  route('POST /api/admin/rides/:id/confirm-boarding', 'admin', async ({ req, res, user, params }) => {
    const r = getRide(params.id);
    if (r.status !== 'accepted') throw new ApiError(409, 'Só é possível confirmar o embarque de corrida aceita e ainda não iniciada.');
    if (!r.arrived_at) throw new ApiError(409, 'O mototaxista ainda não marcou que chegou ao ponto de embarque.');
    if (!ridePaymentOk(r)) throw new ApiError(402, 'O pagamento do passageiro ainda não foi confirmado.');
    const b = await readBody(req);
    const reason = reqStr(b.reason, 'motivo', 300);
    const t = now();
    const ok = db.prepare(`UPDATE rides SET status = 'in_progress', started_at = ?, boarding_confirmed_at = ?,
        boarding_confirmed_by = ?, boarding_method = 'central', boarding_code = NULL,
        boarding_attempts = 0, boarding_locked_until = NULL
      WHERE id = ? AND status = 'accepted'`).run(t, t, user!.id, r.id);
    if (ok.changes !== 1) throw new ApiError(409, 'A corrida mudou de estado.');
    rideEvent(r.id, 'boarding_confirmed', user!.id, `pela central: ${reason}`, 'accepted', 'in_progress');
    audit(user!.id, 'boarding_confirm', 'ride', r.id, reason);
    notify(r.passenger_id, 'ride_started', 'Embarque confirmado pela central',
      { body: 'Boa viagem! Se você não embarcou, toque em "Não embarquei" no app.', rideId: r.id });
    if (r.driver_id) notify(r.driver_id, 'ride_started', 'A central confirmou o embarque', { body: 'Pode iniciar a viagem.', rideId: r.id });
    sseSend(r.passenger_id, 'ride_update', { id: r.id });
    if (r.driver_id) sseSend(r.driver_id, 'ride_update', { id: r.id });
    json(res, 200, { ok: true });
  }),

  route('POST /api/admin/rides/:id/refund', 'admin', async ({ req, res, user, params }) => {
    const r = getRide(params.id);
    const payment = getPaymentByRide(r.id);
    if (!payment) throw new ApiError(404, 'Esta corrida não tem cobrança registrada.');
    const b = await readBody(req);
    const reason = reqStr(b.reason, 'motivo', 300);
    await refundPayment(payment, reason);
    rideEvent(r.id, 'refunded', user!.id, reason);
    audit(user!.id, 'refund', 'ride', r.id, reason);
    notify(r.passenger_id, 'refund', 'Estorno realizado',
      { body: `Sua corrida foi estornada. Motivo: ${reason}`, rideId: r.id });
    json(res, 200, { ok: true });
  }),

  /** Sincroniza o status de um pagamento direto no provedor. */
  route('POST /api/admin/rides/:id/sync-payment', 'admin', async ({ res, params }) => {
    const payment = getPaymentByRide(params.id);
    if (!payment) throw new ApiError(404, 'Cobrança não encontrada.');
    const updated = await syncPayment(payment);
    json(res, 200, { ok: true, status: updated.status });
  }),

  // ---------- credenciais do provedor de pagamento ----------
  /** Nunca devolve o segredo: só os 4 últimos caracteres e a origem. */
  route('GET /api/admin/payment-config', 'admin', ({ res }) => {
    const base = getCredential('PUBLIC_URL') || process.env.PUBLIC_URL || '';
    json(res, 200, {
      credentials: Object.fromEntries(CREDENTIAL_KEYS.map(k => {
        const v = getCredential(k);
        return [k, {
          // a URL pública não é segredo: aparece inteira para conferência
          value: k === 'PUBLIC_URL' ? (v || '') : maskSecret(v),
          filled: !!v,
          source: credentialSource(k),
        }];
      })),
      test_mode: isTestMode(),
      provider: providerName(),
      split_available: splitAvailable(),
      webhook_url: base ? `${base.replace(/\/$/, '')}/api/webhooks/mercadopago` : null,
      oauth_redirect_uri: base ? `${base.replace(/\/$/, '')}/api/mp/oauth/callback` : null,
      charge_timing: getSetting('charge_timing'),
      connected_drivers: (db.prepare(`SELECT COUNT(*) c FROM drivers
        WHERE mp_user_id IS NOT NULL`).get() as any).c,
    });
  }),

  route('PUT /api/admin/payment-config', 'admin', async ({ req, res, user }) => {
    const b = await readBody(req);
    const changed: string[] = [];
    for (const k of CREDENTIAL_KEYS) {
      const v = b.credentials?.[k];
      if (v === undefined || v === null) continue;      // não enviado = não mexe
      const value = String(v).trim();
      if (value.startsWith('••••')) continue;           // valor mascarado: ignora
      if (k === 'PUBLIC_URL' && value && !/^https?:\/\//.test(value)) {
        throw new ApiError(400, 'A URL pública deve começar com https://');
      }
      setCredential(k, value, user!.id);
      changed.push(value ? `${k} definida` : `${k} removida`);
    }
    if (b.charge_timing === 'antes' || b.charge_timing === 'apos_aceite') {
      setSetting('charge_timing', b.charge_timing);
      changed.push(`cobrança: ${b.charge_timing}`);
    }
    if (changed.length) audit(user!.id, 'payment_config', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true, changed, test_mode: isTestMode(), split_available: splitAvailable() });
  }),

  /** Conversa de verdade com o Mercado Pago e diz exatamente o que está errado. */
  route('POST /api/admin/payment-config/test', 'admin', async ({ res }) => {
    const token = getCredential('MP_ACCESS_TOKEN');
    const checks: { item: string; ok: boolean; detail: string }[] = [];

    if (!token) {
      checks.push({ item: 'Access token', ok: false, detail: 'Não configurado — sistema em modo de teste.' });
    } else {
      try {
        const r = await fetch('https://api.mercadopago.com/users/me', {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(12000),
        });
        const d: any = await r.json();
        if (r.ok) {
          checks.push({
            item: 'Access token', ok: true,
            detail: `Conta ${d.nickname || d.id} (${d.site_id || 'MLB'})${token.startsWith('TEST-') ? ' — credencial de TESTE do Mercado Pago' : ''}`,
          });
        } else {
          checks.push({ item: 'Access token', ok: false, detail: d?.message || `HTTP ${r.status}` });
        }
      } catch (e: any) {
        checks.push({ item: 'Access token', ok: false, detail: `Falha de rede: ${e?.message}` });
      }
    }

    const pub = getCredential('MP_PUBLIC_KEY');
    checks.push({
      item: 'Chave pública (cartão)', ok: !!pub,
      detail: pub ? 'Configurada — cobrança no cartão liberada.' : 'Sem ela o cartão fica indisponível (Pix funciona).',
    });

    const secret = getCredential('MP_WEBHOOK_SECRET');
    checks.push({
      item: 'Assinatura do webhook', ok: !!secret,
      detail: secret ? 'Configurada — eventos sem assinatura válida são recusados.'
        : 'Sem ela os webhooks só são registrados, nunca aplicados.',
    });

    const base = getCredential('PUBLIC_URL') || process.env.PUBLIC_URL;
    checks.push({
      item: 'URL pública', ok: !!base,
      detail: base ? `Webhook: ${base.replace(/\/$/, '')}/api/webhooks/mercadopago`
        : 'Necessária para receber webhooks e conectar contas dos parceiros.',
    });

    checks.push({
      item: 'Split automático', ok: splitAvailable(),
      detail: splitAvailable()
        ? 'Pronto: os parceiros já podem conectar a conta deles.'
        : 'Faltam MP_CLIENT_ID e MP_CLIENT_SECRET do seu aplicativo no Mercado Pago.',
    });

    const recent = db.prepare(`SELECT COUNT(*) c FROM webhook_events
      WHERE received_at > ?`).get(now() - 7 * 86400_000) as any;
    checks.push({
      item: 'Webhooks recebidos (7 dias)', ok: recent.c > 0,
      detail: recent.c > 0 ? `${recent.c} evento(s) recebido(s).`
        : 'Nenhum evento ainda — cadastre a URL no painel do Mercado Pago.',
    });

    json(res, 200, { checks, test_mode: isTestMode(), ready: checks[0].ok });
  }),

  /** Parceiros com conta conectada (visão do split). */
  route('GET /api/admin/split-drivers', 'admin', ({ res }) => {
    const rows = db.prepare(`SELECT d.user_id, u.name, d.mp_nickname, d.mp_connected_at,
        d.mp_user_id IS NOT NULL connected
      FROM drivers d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'approved' ORDER BY connected DESC, u.name`).all();
    json(res, 200, { drivers: rows, split_available: splitAvailable() });
  }),

  // ---------- Mapas (Mapbox) ----------
  route('GET /api/admin/maps-config', 'admin', async ({ res }) => {
    const { mapboxEnabled, cacheStats, publicToken, serverToken, mapStyle, MAP_STYLES } =
      await import('./mapbox.ts');
    const { googleEnabled, googleVisualEnabled, serverKey: googleServerKey } =
      await import('./google-maps.ts');
    const { baseStats } = await import('./address-base.ts');
    const usage = db.prepare(`SELECT route_provider provider, route_mode mode, COUNT(*) qtd
      FROM rides WHERE route_provider IS NOT NULL
      GROUP BY route_provider, route_mode`).all();
    json(res, 200, {
      credentials: Object.fromEntries(MAPS_CREDENTIAL_KEYS.map(k => {
        const v = getCredential(k);
        return [k, { value: maskSecret(v), filled: !!v, source: credentialSource(k) }];
      })),
      provider: getSetting('maps_provider'),
      city_name: getSetting('city_name'),
      active_routing: googleEnabled() ? 'google' : mapboxEnabled() ? 'mapbox' : 'osrm',
      active_visual: googleVisualEnabled() ? 'google'
        : (getSetting('maps_provider') !== 'osm' && publicToken()) ? 'mapbox' : 'osm',
      has_server_token: !!serverToken(),
      has_google_key: !!googleServerKey(),
      style: mapStyle(),
      styles: MAP_STYLES,
      address_base: baseStats(),
      cache: cacheStats(),
      usage,
      cache_hours: { route: getSettingNum('cache_route_hours') },
      // último motivo de recusa da chave do navegador, informado pelo próprio app
      browser_error: (() => { try { return JSON.parse(getSetting('google_browser_error') || 'null'); } catch { return null; } })(),
    });
  }),

  route('PUT /api/admin/maps-config', 'admin', async ({ req, res, user }) => {
    const { MAP_STYLES } = await import('./mapbox.ts');
    const b = await readBody(req);

    // valida tudo antes de gravar qualquer coisa
    const tokens: [string, string][] = [];
    for (const k of MAPS_CREDENTIAL_KEYS) {
      const v = b.credentials?.[k];
      if (v === undefined || v === null) continue;
      const value = String(v).trim();
      if (value.startsWith('••••')) continue;
      if (value && k === 'MAPBOX_PUBLIC_TOKEN' && !value.startsWith('pk.')) {
        // este token vai ao navegador de todo mundo: um secreto (sk.) jamais pode entrar aqui
        throw new ApiError(400, value.startsWith('sk.')
          ? 'Esse é um token SECRETO (sk.). No campo do token público use o que começa com "pk.".'
          : 'O token público do Mapbox começa com "pk." — copie-o inteiro de account.mapbox.com.');
      }
      if (value && k === 'MAPBOX_SERVER_TOKEN' && !/^(pk|sk)\./.test(value)) {
        throw new ApiError(400, 'O token de servidor do Mapbox começa com "pk." ou "sk.".');
      }
      if (value && (k === 'GOOGLE_MAPS_BROWSER_KEY' || k === 'GOOGLE_MAPS_SERVER_KEY')
        && !/^[A-Za-z0-9_-]{20,120}$/.test(value)) {
        throw new ApiError(400, 'Essa não parece uma chave do Google Maps. Copie-a inteira de "APIs e serviços → Credenciais" (começa com "AIza").');
      }
      tokens.push([k, value]);
    }
    if (b.provider !== undefined && !MAPS_PROVIDERS.includes(String(b.provider))) {
      throw new ApiError(400, 'Provedor de mapas desconhecido.');
    }
    if (b.style !== undefined && !MAP_STYLES[String(b.style)]) {
      throw new ApiError(400, 'Estilo de mapa desconhecido.');
    }
    let cacheRoute: number | null = null;
    if (b.cache_hours?.route !== undefined) {
      const n = Number(b.cache_hours.route);
      if (!Number.isFinite(n) || n < 0 || n > 8760) {
        throw new ApiError(400, 'Validade de cache deve estar entre 0 e 8760 horas.');
      }
      cacheRoute = Math.round(n);
    }

    const changed: string[] = [];
    for (const [k, value] of tokens) {
      setCredential(k, value, user!.id);
      changed.push(value ? `${k} definido` : `${k} removido`);
    }
    // chave do navegador trocada: o erro antigo deixa de valer
    if (tokens.some(([k]) => k === 'GOOGLE_MAPS_BROWSER_KEY')) setSetting('google_browser_error', '');
    if (b.provider !== undefined) {
      setSetting('maps_provider', String(b.provider));
      changed.push(`provedor: ${b.provider}`);
    }
    if (b.style !== undefined) {
      setSetting('mapbox_style', String(b.style));
      changed.push(`estilo: ${b.style}`);
    }
    if (cacheRoute !== null) {
      setSetting('cache_route_hours', String(cacheRoute));
      changed.push(`cache de rotas: ${cacheRoute}h`);
    }
    if (changed.length) audit(user!.id, 'maps_config', 'settings', undefined, changed.join('; '));
    json(res, 200, { ok: true, changed });
  }),

  /** Chama as APIs do Mapbox e do Google de verdade e relata o que funciona. */
  route('POST /api/admin/maps-config/test', 'admin', async ({ res }) => {
    const { testMapboxToken } = await import('./mapbox.ts');
    const { testGoogleKeys } = await import('./google-maps.ts');
    const { testGoogleGeocoding } = await import('./house-number.ts');
    const mapbox = await testMapboxToken();
    const google = await testGoogleKeys();
    // com o Google ligado, a falta do token do Mapbox não é problema: ele é só reserva
    if (google.length && mapbox.length === 1 && !mapbox[0].ok) {
      mapbox[0].detail = 'Não configurado — opcional: serve de reserva se o Google falhar.';
    }
    json(res, 200, { checks: [...mapbox, ...google, await testGoogleGeocoding()] });
  }),

  // ---------- estabelecimentos cadastrados à mão ----------
  route('GET /api/admin/places', 'admin', async ({ res }) => {
    const { manualPlaces, hiddenPlaces } = await import('./address-base.ts');
    json(res, 200, { places: manualPlaces(), hidden: hiddenPlaces() });
  }),

  /**
   * Cadastra um estabelecimento que o OSM não tem ("Mercado Lorena",
   * "Advocacia Fulano"...). Entra na base local e aparece na busca na hora.
   */
  route('POST /api/admin/places', 'admin', async ({ req, res, user }) => {
    const { addManualPlace } = await import('./address-base.ts');
    const b = await readBody(req);
    const name = reqStr(b.name, 'nome', 120);
    const tags = b.tags ? String(b.tags).slice(0, 200) : null;
    const detail = b.detail ? String(b.detail).slice(0, 200) : null;
    const lat = reqNum(b.lat, 'lat'), lng = reqNum(b.lng, 'lng');
    const cLat = getSettingNum('center_lat'), cLng = getSettingNum('center_lng');
    const radius = getSettingNum('coverage_radius_km') * 1000;
    const { haversineM } = await import('./util.ts');
    if (haversineM(lat, lng, cLat, cLng) > radius) {
      throw new ApiError(422, 'O ponto está fora da área de cobertura.');
    }
    // Já existe? Não sobrescreve sem a central confirmar (antes trocava em silêncio)
    const { findPlaceConflict } = await import('./address-base.ts');
    const conflict = findPlaceConflict(name, lat, lng);
    if (conflict && b.replace !== true) {
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: conflict.kind === 'mesmo_nome'
          ? `Já existe um local chamado "${conflict.name}" (${conflict.source === 'manual' ? 'cadastro manual' : 'OpenStreetMap'}, a ${conflict.dist_m} m deste ponto).`
          : `Já existe "${conflict.name}" a ${conflict.dist_m} m deste ponto. Pode ser o mesmo lugar.`,
        conflict,
      }));
      return;
    }
    if (conflict?.kind === 'parecido_perto' && b.replace === true) {
      // é outro lugar: cadastra com o nome dado, sem mexer no parecido
    } else if (conflict?.kind === 'mesmo_nome') {
      audit(user!.id, 'place_replace', 'settings', String(conflict.id), `${name} (substituiu a posição/dados anteriores)`);
    }
    const id = addManualPlace(name, tags, detail, lat, lng);
    audit(user!.id, 'place_add', 'settings', undefined, name);
    json(res, 200, { ok: true, id });
  }),

  /**
   * Importação de planilha de locais. `dry_run: true` só confere (prévia);
   * sem ele, cadastra as linhas novas numa única transação. Linhas que já
   * existem ou parecem duplicadas nunca são gravadas por aqui.
   */
  route('POST /api/admin/places/import', 'admin', async ({ req, res, user }) => {
    const { importManualPlaces } = await import('./address-base.ts');
    const b = await readBody(req, 4_000_000);
    if (!Array.isArray(b.rows) || !b.rows.length) throw new ApiError(400, 'Envie as linhas da planilha.');
    if (b.rows.length > 3000) throw new ApiError(400, 'Planilha grande demais: no máximo 3.000 linhas por vez.');
    const area = {
      lat: getSettingNum('center_lat'), lng: getSettingNum('center_lng'),
      radiusM: getSettingNum('coverage_radius_km') * 1000,
    };
    const dry = b.dry_run !== false;
    const results = importManualPlaces(b.rows, area, dry);
    const count = (s: string) => results.filter(r => r.status === s).length;
    const summary = {
      total: results.length, novos: count('novo'), ja_existem: count('ja_existe'),
      possiveis_duplicatas: count('possivel_duplicata'), repetidos_na_planilha: count('repetido_na_planilha'),
      fora_da_area: count('fora_da_area'), invalidos: count('invalido'),
    };
    if (!dry) {
      audit(user!.id, 'places_import', 'settings', undefined,
        `${summary.novos} cadastrado(s) de ${summary.total} linha(s)${b.source ? ` · fonte: ${String(b.source).slice(0, 120)}` : ''}`);
    }
    json(res, 200, { dry_run: dry, summary, results });
  }),

  route('DELETE /api/admin/places/:id', 'admin', async ({ res, user, params }) => {
    const { removeManualPlace } = await import('./address-base.ts');
    if (!removeManualPlace(Number(params.id))) {
      throw new ApiError(404, 'Local não encontrado (só cadastros manuais podem ser removidos).');
    }
    audit(user!.id, 'place_remove', 'settings', params.id);
    json(res, 200, { ok: true });
  }),

  /**
   * Baixa do OpenStreetMap todas as ruas, bairros e locais da cidade e
   * regrava a base local de endereços (busca instantânea, sem serviço externo).
   */
  route('POST /api/admin/maps-config/import-base', 'admin', async ({ res, user }) => {
    const { importAddressBase } = await import('./address-base.ts');
    const r = await importAddressBase();
    audit(user!.id, 'address_base_import', 'settings', undefined,
      `${r.ruas} rua(s), ${r.bairros} bairro(s), ${r.locais} local(is)`);
    json(res, 200, { ok: true, ...r });
  }),

  /**
   * Endereços oficiais do IBGE (CNEFE, Censo 2022): números de casa com
   * posição exata e ruas/localidades que faltam. `dry_run` (padrão) só confere.
   */
  route('POST /api/admin/cnefe/import', 'admin', async ({ req, res, user }) => {
    const { importCnefe } = await import('./cnefe.ts');
    const b = await readBody(req, 40 * 1024 * 1024);
    if (typeof b.csv !== 'string' || b.csv.length < 100) throw new ApiError(400, 'Envie o arquivo CSV do CNEFE.');
    const area = {
      lat: getSettingNum('center_lat'), lng: getSettingNum('center_lng'),
      radiusM: getSettingNum('coverage_radius_km') * 1000,
    };
    const dry = b.dry_run !== false;
    let r;
    try { r = importCnefe(b.csv, area, dry); }
    catch (e: any) { throw new ApiError(400, e?.message || 'Arquivo inválido.'); }
    if (!dry) {
      setSetting('cnefe_imported_at', String(Date.now()));
      audit(user!.id, 'cnefe_import', 'settings', undefined,
        `${r.ruas.novas} rua(s), ${r.localidades.novas} localidade(s), ${r.numeros.novos} número(s) de casa`);
    }
    json(res, 200, { dry_run: dry, ...r });
  }),

  route('POST /api/admin/maps-config/clear-cache', 'admin', async ({ res, user }) => {
    const before = (db.prepare('SELECT COUNT(*) c FROM geo_cache').get() as any).c;
    db.prepare('DELETE FROM geo_cache').run();
    audit(user!.id, 'maps_cache_clear', 'settings', undefined, `${before} entrada(s)`);
    json(res, 200, { ok: true, removed: before });
  }),

  // ---------- ocorrências / disputas ----------
  route('GET /api/admin/issues', 'admin', ({ res, query }) => {
    const status = query.get('status');
    const rows = db.prepare(`SELECT i.*, u.name user_name, r.origin_text, r.dest_text,
        r.price_cents, r.status ride_status, du.name driver_name,
        r.boarding_confirmed_at, r.boarding_method, r.boarding_dist_m, r.arrived_at,
        bu.name boarding_confirmed_by_name
      FROM ride_issues i
      JOIN users u ON u.id = i.user_id
      JOIN rides r ON r.id = i.ride_id
      LEFT JOIN users du ON du.id = r.driver_id
      LEFT JOIN users bu ON bu.id = r.boarding_confirmed_by
      ${status ? 'WHERE i.status = ?' : ''}
      ORDER BY i.created_at DESC LIMIT 200`).all(...(status ? [status] : []));
    json(res, 200, { issues: rows });
  }),

  /**
   * Resolve a ocorrência. Em disputa o administrador decide o destino do
   * dinheiro: concluir (libera comissão e repasse) ou estornar ao passageiro.
   */
  route('POST /api/admin/issues/:id/resolve', 'admin', async ({ req, res, user, params }) => {
    const issue = db.prepare('SELECT * FROM ride_issues WHERE id = ?').get(params.id) as any;
    if (!issue) throw new ApiError(404, 'Ocorrência não encontrada.');
    if (issue.status === 'resolvida' || issue.status === 'rejeitada') {
      throw new ApiError(409, 'Esta ocorrência já foi encerrada.');
    }
    const b = await readBody(req);
    const action = reqStr(b.action, 'ação', 30); // concluir | estornar | rejeitar
    const note = typeof b.note === 'string' ? b.note.slice(0, 500) : '';
    const r = getRide(issue.ride_id);

    if (action === 'concluir') {
      if (r.status === 'disputed') {
        db.prepare(`UPDATE rides SET status = 'awaiting_confirmation', auto_confirm_at = ?
          WHERE id = ? AND status = 'disputed'`).run(now(), r.id);
        await finalizeRide(r.id, 'admin');
      }
    } else if (action === 'estornar') {
      const payment = getPaymentByRide(r.id);
      if (payment) await refundPayment(payment, `Disputa resolvida: ${note}`);
      if (r.status === 'disputed') {
        db.prepare(`UPDATE rides SET status = 'cancelled', cancelled_at = ?,
          cancelled_by = 'admin', cancel_reason = ?, cancel_prev_status = 'disputed'
          WHERE id = ?`).run(now(), `Disputa: ${note}`, r.id);
        rideEvent(r.id, 'cancelled_by_admin', user!.id, note, 'disputed', 'cancelled');
      }
    } else if (action !== 'rejeitar') {
      throw new ApiError(400, 'Ação inválida (concluir, estornar ou rejeitar).');
    }

    db.prepare(`UPDATE ride_issues SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ?
      WHERE id = ?`)
      .run(action === 'rejeitar' ? 'rejeitada' : 'resolvida',
        `${action}: ${note}`, user!.id, now(), params.id);
    audit(user!.id, `issue_${action}`, 'ride', r.id, note);
    notify(issue.user_id, 'issue_resolved', 'Sua ocorrência foi analisada',
      { body: note || 'Confira os detalhes no aplicativo.', rideId: r.id });
    if (r.driver_id) {
      notify(r.driver_id, 'issue_resolved', 'Ocorrência encerrada',
        { body: note || 'A análise foi concluída.', rideId: r.id });
    }
    sseSend(r.passenger_id, 'ride_update', { id: r.id });
    json(res, 200, { ok: true });
  }),

  // ---------- cópias de segurança ----------
  route('GET /api/admin/backups', 'admin', async ({ res }) => {
    const { listBackups } = await import('./maintenance.ts');
    json(res, 200, { backups: listBackups() });
  }),
  route('POST /api/admin/backups', 'admin', async ({ res, user }) => {
    const { dailyBackupIfDue, listBackups } = await import('./maintenance.ts');
    const file = dailyBackupIfDue(Date.now(), true);   // cópia agora, fora do horário
    audit(user!.id, 'backup_create', 'db', undefined, file ? file.split('/').pop() : '');
    json(res, 201, { ok: true, backups: listBackups() });
  }),
  /** Baixar uma cópia (contém dados pessoais: só a central, e fica na auditoria). */
  route('GET /api/admin/backups/:name', 'admin', async ({ res, user, params }) => {
    const { backupDir, listBackups } = await import('./maintenance.ts');
    const name = params.name;
    if (!/^assis-diario-[0-9TZ-]+\.db$/.test(name) || !listBackups().some(b => b.name === name)) {
      throw new ApiError(404, 'Cópia não encontrada.');
    }
    audit(user!.id, 'backup_download', 'db', undefined, name);
    const file = (await import('node:path')).join(backupDir(), name);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.sqlite3', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="${name}"`,
    });
    (await import('node:fs')).createReadStream(file).pipe(res);
  }),

  // ---------- auditoria ----------
  route('GET /api/admin/audit', 'admin', ({ res }) => {
    const rows = db.prepare(`SELECT a.*, u.name admin_name FROM admin_audit_logs a
      LEFT JOIN users u ON u.id = a.admin_id ORDER BY a.created_at DESC LIMIT 200`).all();
    json(res, 200, { logs: rows });
  }),

  // ---------- suporte ----------
  route('GET /api/admin/support', 'admin', ({ res }) => {
    const rows = db.prepare(`SELECT s.*, u.name user_name, u.role user_role
      FROM support_messages s JOIN users u ON u.id = s.user_id
      ORDER BY s.created_at DESC LIMIT 100`).all();
    json(res, 200, { messages: rows });
  }),
  route('POST /api/admin/support/:id/reply', 'admin', async ({ req, res, user, params }) => {
    const msg = db.prepare('SELECT * FROM support_messages WHERE id = ?').get(params.id) as any;
    if (!msg) throw new ApiError(404, 'Mensagem não encontrada.');
    const b = await readBody(req);
    const body = reqStr(b.body, 'resposta', 2000);
    db.prepare(`INSERT INTO support_replies (id, message_id, admin_id, body, created_at)
      VALUES (?,?,?,?,?)`).run(id('rep'), params.id, user!.id, body, now());
    db.prepare(`UPDATE support_messages SET status = 'respondido' WHERE id = ?`).run(params.id);
    notify(msg.user_id, 'support_reply', 'Resposta do suporte', body.slice(0, 120));
    json(res, 201, { ok: true });
  }),
];
