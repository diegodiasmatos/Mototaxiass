import { db, getSetting, getSettingNum } from './db.ts';
import { ApiError } from './util.ts';

export interface Fare {
  category: string;
  label: string;
  base_cents: number;
  included_m: number;
  per_km_cents: number;
}

export function getFare(category: string): Fare {
  const row = db.prepare('SELECT * FROM fare_settings WHERE category = ?').get(category) as any;
  if (!row) throw new ApiError(400, 'Categoria inválida.');
  return row as Fare;
}

export function allFares(): Fare[] {
  return db.prepare('SELECT * FROM fare_settings ORDER BY base_cents').all() as any[];
}

/**
 * Preço em centavos inteiros: base até `included_m`, depois valor por km
 * PROPORCIONAL à distância excedente (ex.: 5 km econômica = 550 + 3×200 = 1150).
 * Arredondamento: centavo mais próximo.
 */
export function computePriceCents(fare: Fare, distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM < 0) throw new ApiError(400, 'Distância inválida.');
  const extraM = Math.max(0, distanceM - fare.included_m);
  return fare.base_cents + Math.round((extraM * fare.per_km_cents) / 1000);
}

export interface CommissionSplit {
  commission_pct: number;
  commission_cents: number;
  driver_cents: number;
}

/** Divide o valor da corrida entre plataforma e mototaxista (centavos inteiros). */
export function splitCommission(priceCents: number, pct?: number): CommissionSplit {
  const commission_pct = pct ?? getSettingNum('commission_pct');
  const commission_cents = Math.round(priceCents * commission_pct / 100);
  return { commission_pct, commission_cents, driver_cents: priceCents - commission_cents };
}

// ---------------------------------------------------------------
// Tarifa noturna
// ---------------------------------------------------------------
//
// Adicional percentual sobre o preço normal em uma faixa de horário, pelo
// relógio de Assis Chateaubriand (America/Sao_Paulo) no SERVIDOR — o horário
// do aparelho do passageiro nunca entra na conta. Início incluído, fim
// excluído: 21:00–07:00 vale de 21:00:00 até 06:59:59 (atravessa a meia-noite).
//
// Momento do cálculo: na COTAÇÃO (o passageiro vê o preço) e reconferido no
// PEDIDO da corrida; se a faixa virou entre os dois, o pedido é recusado e o
// app mostra o preço novo. Depois de pedida, a corrida guarda valor normal,
// percentual, adicional e total — nada disso muda depois (nem com a corrida
// atravessando a meia-noite, nem se a central mudar a configuração).

export const NIGHT_TZ = 'America/Sao_Paulo';

export interface NightRule { enabled: boolean; pct: number; start: string; end: string }

export function parseHHMM(s: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function nightRule(): NightRule {
  return {
    enabled: getSetting('night_fare_enabled') === '1',
    pct: Math.max(0, getSettingNum('night_fare_pct') || 0),
    start: getSetting('night_fare_start') || '21:00',
    end: getSetting('night_fare_end') || '07:00',
  };
}

const _fmt = new Intl.DateTimeFormat('en-GB', { timeZone: NIGHT_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Minutos desde a meia-noite no horário de Assis Chateaubriand. */
export function localMinutes(t: number): number {
  const p = _fmt.formatToParts(new Date(t));
  const h = Number(p.find(x => x.type === 'hour')!.value), m = Number(p.find(x => x.type === 'minute')!.value);
  return (h % 24) * 60 + m;
}

/** A faixa noturna vale no instante t? */
export function isNight(t: number, rule: NightRule = nightRule()): boolean {
  if (!rule.enabled || !(rule.pct > 0)) return false;
  const s = parseHHMM(rule.start), e = parseHHMM(rule.end);
  if (s == null || e == null || s === e) return false;
  const m = localMinutes(t);
  return s < e ? (m >= s && m < e) : (m >= s || m < e);   // s > e: atravessa a meia-noite
}

export interface PriceBreakdown {
  base_price_cents: number;  // valor normal da corrida
  night_pct: number;         // percentual aplicado (0 = sem adicional)
  night_cents: number;       // valor do adicional
  price_cents: number;       // total a pagar (base da comissão)
}

/** Aplica um percentual sobre o valor normal (centavos inteiros, arredondamento ao centavo). */
export function applySurcharge(normalCents: number, pct: number): PriceBreakdown {
  const total = pct > 0 ? Math.round(normalCents * (100 + pct) / 100) : normalCents;
  return { base_price_cents: normalCents, night_pct: pct > 0 ? pct : 0, night_cents: total - normalCents, price_cents: total };
}

/** Preço final no instante t (com ou sem o adicional noturno). */
export function priceAt(normalCents: number, t: number, rule: NightRule = nightRule()): PriceBreakdown {
  return applySurcharge(normalCents, isNight(t, rule) ? rule.pct : 0);
}
