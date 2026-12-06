/**
 * VAIRO EMPRESAS — regras do módulo de entregas (núcleo, sem rotas HTTP).
 *
 * Acesso: enquanto `emp_enabled` != '1', só administradores e as contas de
 * teste (emp_testers) enxergam o módulo; para todo o resto, as rotas e as
 * páginas respondem como se não existissem (404).
 *
 * Códigos: dois códigos de 6 dígitos por entrega (retirada e entrega),
 * gerados com crypto, diferentes entre si, guardados só como HMAC ligado à
 * entrega e ao tipo — um código não confirma a outra etapa nem outra entrega.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, getSetting } from '../db.ts';
import { ApiError, dataDir, now, secret } from '../util.ts';
import type { SessionUser } from '../router.ts';

// ---------------------------------------------------------------
// Configuração (com padrão próprio: não mexe nos padrões do app)
// ---------------------------------------------------------------

export const EMP_DEFAULTS: Record<string, string> = {
  emp_enabled: '0',               // 0 = só central e contas de teste
  emp_base_cents: '800',          // tarifa base da entrega
  emp_per_km_cents: '200',        // por km de rota
  emp_max_weight_g: '10000',      // 10 kg
  emp_max_side_cm: '45',          // maior lado
  emp_max_sum_cm: '120',          // soma dos três lados (cabe no baú)
  emp_max_declared_cents: '200000', // R$ 2.000,00
  emp_cold_chain: '0',            // 1 = há estrutura para refrigerados
  emp_code_ttl_h: '48',           // validade dos códigos
  emp_max_attempts: '5',          // erros seguidos antes da espera
  emp_lock_min: '10',             // espera depois dos erros
};
export function empSetting(key: string): string {
  const v = getSetting(key);
  return v === '' || v === undefined || v === null ? (EMP_DEFAULTS[key] ?? '') : v;
}
export function empNum(key: string): number {
  const n = Number(empSetting(key));
  return Number.isFinite(n) ? n : Number(EMP_DEFAULTS[key] ?? 0);
}

// ---------------------------------------------------------------
// Acesso
// ---------------------------------------------------------------

export function isTester(userId: string): boolean {
  return !!db.prepare('SELECT 1 FROM emp_testers WHERE user_id = ?').get(userId);
}
export function empAccess(u: SessionUser | null): boolean {
  if (!u || u.blocked) return false;
  if (u.role === 'admin') return true;
  if (empSetting('emp_enabled') === '1') return true;
  return isTester(u.id);
}
/** Central do módulo: para quem não é administrador, a rota "não existe". */
export function requireEmpAdmin(u: SessionUser | null): SessionUser {
  if (!u) throw new ApiError(401, 'Faça login para continuar.');
  if (u.role !== 'admin' || u.blocked) throw new ApiError(404, 'Rota não encontrada.');
  return u;
}
/** Sem acesso: responde como rota inexistente (o módulo não "aparece"). */
export function requireEmp(u: SessionUser | null, roles?: string[]): SessionUser {
  if (!u) throw new ApiError(401, 'Faça login para continuar.');
  if (!empAccess(u)) throw new ApiError(404, 'Rota não encontrada.');
  if (roles && !roles.includes(u.role)) throw new ApiError(403, 'Você não tem permissão para esta operação.');
  return u;
}

// ---------------------------------------------------------------
// Catálogos e regras de transporte
// ---------------------------------------------------------------

export const CATEGORIES: Record<string, string> = {
  farmacia: 'Farmácia',
  roupas: 'Roupas e acessórios',
  eletronicos: 'Eletrônicos',
  documentos: 'Documentos',
  diversos: 'Produtos diversos',
  outros: 'Outros produtos permitidos',
};
export const CARE: Record<string, string> = {
  comum: 'Produto comum',
  fragil: 'Produto frágil',
  eletronico: 'Eletrônico',
  vidro: 'Vidro ou material quebrável',
  nao_inclinar: 'Não pode ser inclinado',
  vertical: 'Manter na posição vertical',
  outro: 'Outro cuidado especial',
};
/** Precisa do alerta de fragilidade (e da confirmação do motociclista). */
export const isFragile = (care: string) => care !== 'comum';

/** Política de produtos proibidos e restritos (mostrada ao remetente). */
export const PROHIBITED = [
  'Armas, munições, explosivos e fogos de artifício',
  'Drogas ilícitas e medicamentos controlados sem a documentação exigida',
  'Produtos inflamáveis, corrosivos, tóxicos ou gás (botijão, combustível, solventes)',
  'Dinheiro em espécie, joias de alto valor e títulos ao portador',
  'Animais vivos',
  'Alimentos perecíveis ou medicamentos que exigem refrigeração, sem estrutura adequada',
  'Objetos que comprometam o equilíbrio da moto (longos, largos ou acima do peso máximo)',
  'Qualquer item de transporte proibido pela lei',
];

export const DRIVER_ISSUES: Record<string, string> = {
  remetente_ausente: 'Remetente ausente',
  destinatario_ausente: 'Destinatário ausente',
  endereco_incorreto: 'Endereço incorreto',
  embalagem_danificada: 'Embalagem danificada ou aberta',
  codigo_incorreto: 'Código incorreto',
  impossivel_transportar: 'Impossível transportar',
  problema_mecanico: 'Problema mecânico',
  acidente: 'Acidente ou imprevisto',
  outro: 'Outro',
};
export const SENDER_ISSUES: Record<string, string> = {
  atraso: 'Atraso',
  nao_entregue: 'Não foi entregue',
  avaria: 'Encomenda avariada',
  extravio: 'Encomenda extraviada',
  conduta: 'Conduta do motociclista',
  outro: 'Outro',
};

/** Estados. Até a retirada a entrega pode ser cancelada; depois, não. */
export const BEFORE_PICKUP = ['aguardando_motorista', 'motorista_a_caminho', 'no_local_retirada'];
export const WITH_DRIVER = ['motorista_a_caminho', 'no_local_retirada', 'em_transporte', 'no_destino', 'em_analise', 'em_devolucao'];
export const STATUS_PT: Record<string, string> = {
  aguardando_motorista: 'Procurando motociclista',
  motorista_a_caminho: 'Motociclista a caminho da retirada',
  no_local_retirada: 'Motociclista no local de retirada',
  em_transporte: 'Encomenda retirada — em transporte',
  no_destino: 'Motociclista no destino',
  entregue: 'Entregue',
  cancelada: 'Cancelada',
  em_analise: 'Em análise pela central',
  em_devolucao: 'Voltando ao remetente',
  devolvida: 'Devolvida ao remetente',
};

/** Confere peso, medidas, valor declarado e refrigeração. */
export function checkTransportRules(p: {
  category: string; weight_g: number; dims: [number, number, number]; declared_cents: number;
  needs_refrigeration: boolean; accept_policy: boolean;
}): void {
  if (!CATEGORIES[p.category]) throw new ApiError(400, 'Categoria inválida.');
  if (!p.accept_policy) {
    throw new ApiError(400, 'Confirme que a encomenda não contém itens proibidos ou restritos.');
  }
  const maxW = empNum('emp_max_weight_g');
  if (!Number.isInteger(p.weight_g) || p.weight_g <= 0) throw new ApiError(400, 'Informe o peso aproximado.');
  if (p.weight_g > maxW) {
    throw new ApiError(422, `Peso acima do permitido para moto (máximo ${(maxW / 1000).toLocaleString('pt-BR')} kg).`);
  }
  if (p.dims.some(d => !Number.isInteger(d) || d <= 0)) throw new ApiError(400, 'Informe as medidas aproximadas (cm).');
  const maxSide = empNum('emp_max_side_cm'), maxSum = empNum('emp_max_sum_cm');
  if (Math.max(...p.dims) > maxSide) {
    throw new ApiError(422, `Medida acima do permitido: o maior lado pode ter até ${maxSide} cm (cabe no baú).`);
  }
  if (p.dims[0] + p.dims[1] + p.dims[2] > maxSum) {
    throw new ApiError(422, `Volume acima do permitido: a soma dos três lados pode ter até ${maxSum} cm.`);
  }
  const maxDecl = empNum('emp_max_declared_cents');
  if (!Number.isInteger(p.declared_cents) || p.declared_cents < 0) throw new ApiError(400, 'Valor declarado inválido.');
  if (p.declared_cents > maxDecl) {
    throw new ApiError(422, `Valor declarado acima do limite da plataforma (R$ ${(maxDecl / 100).toFixed(2).replace('.', ',')}).`);
  }
  if (p.needs_refrigeration && empSetting('emp_cold_chain') !== '1') {
    throw new ApiError(422, 'Produtos que precisam de refrigeração ainda não são aceitos: não há estrutura adequada de transporte.');
  }
}

export function priceFor(distanceM: number): number {
  const km = Math.max(0, distanceM) / 1000;
  return Math.round(empNum('emp_base_cents') + km * empNum('emp_per_km_cents'));
}

// ---------------------------------------------------------------
// Códigos de segurança
// ---------------------------------------------------------------

export type CodeKind = 'retirada' | 'entrega';

export function newCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}
/** HMAC ligado à entrega e ao tipo: o mesmo número não vale em outra etapa nem em outra entrega. */
export function codeHash(deliveryId: string, kind: CodeKind, code: string): string {
  return crypto.createHmac('sha256', secret()).update(`vairo-empresas|${kind}|${deliveryId}|${code}`).digest('hex');
}
export function codeMatches(deliveryId: string, kind: CodeKind, typed: string, storedHash: string): boolean {
  if (!/^\d{6}$/.test(typed)) return false;
  const a = Buffer.from(codeHash(deliveryId, kind, typed), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** Dois códigos novos e diferentes entre si. */
export function codePair(): { pickup: string; delivery: string } {
  const pickup = newCode();
  let delivery = newCode();
  while (delivery === pickup) delivery = newCode();
  return { pickup, delivery };
}
export function codeTtlMs(): number { return Math.max(1, empNum('emp_code_ttl_h')) * 3600_000; }

// ---------------------------------------------------------------
// Histórico e fotos
// ---------------------------------------------------------------

/** Registro de histórico (só inclusão). */
export function empEvent(deliveryId: string, type: string, actor: { id?: string; role?: string } | null,
  details?: unknown, loc?: { lat?: unknown; lng?: unknown }): void {
  const lat = Number(loc?.lat), lng = Number(loc?.lng);
  const ok = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  db.prepare(`INSERT INTO emp_events (delivery_id, type, actor_id, actor_role, details, lat, lng, at)
    VALUES (?,?,?,?,?,?,?,?)`).run(deliveryId, type, actor?.id ?? null, actor?.role ?? 'sistema',
    details === undefined || details === null ? null : (typeof details === 'string' ? details : JSON.stringify(details)),
    ok ? lat : null, ok ? lng : null, now());
}

export function photosDir(deliveryId: string): string {
  const d = path.join(dataDir(), 'emp-photos', deliveryId.replace(/[^a-zA-Z0-9_]/g, ''));
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}
