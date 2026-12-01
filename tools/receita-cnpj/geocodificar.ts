/**
 * Endereço (logradouro + número) → coordenada, usando SÓ a base do próprio app
 * (números de casa do IBGE/CNEFE). Sem número localizado: fica de fora.
 * uso: node geocodificar.ts <estab.json> <banco.db> <saida.csv> <relatorio.json>
 */
import fs from 'node:fs';
const [inp, dbFile, out, rel] = process.argv.slice(2);
const { initDb } = await import('../../server/db.ts');
initDb(dbFile);
const { searchBase } = await import('../../server/address-base.ts');

const rows = JSON.parse(fs.readFileSync(inp, 'utf8'));
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const TIPOS = new Set(['rua', 'avenida', 'av', 'travessa', 'praca', 'rodovia', 'alameda', 'estrada', 'r']);
const core = (s: string) => norm(s).split(' ').filter(w => !TIPOS.has(w) && !['de', 'da', 'do', 'das', 'dos'].includes(w)).join(' ');

const stats: Record<string, number> = {};
const bump = (k: string) => { stats[k] = (stats[k] || 0) + 1; };
const ok: any[] = [];
for (const r of rows) {
  const num = (r.numero.match(/^\d{1,5}/) || [])[0];
  if (!num || Number(num) === 0) { bump('sem_numero'); continue; }
  const q = `${r.tipo_log} ${r.logradouro} ${num}`;
  const hits = searchBase(q, 5).filter((h: any) => h.kind === 'rua' && h.number);
  // a rua achada precisa ser a mesma do cadastro (não só parecida)
  const want = core(r.logradouro);
  const h = hits.find((x: any) => core(x.name) === want) || hits.find((x: any) => core(x.name).includes(want) && want.length >= 6);
  if (!h) { bump('rua_nao_encontrada'); continue; }
  if (h.number_how !== 'exato' && h.number_how !== 'interpolado') { bump('numero_nao_localizado'); continue; }
  bump('ok_' + h.number_how);
  ok.push({ ...r, rua: h.name, lat: h.lat, lng: h.lng, how: h.number_how });
}
// mesmo nome em lugares diferentes (filiais): acrescenta o bairro; mesmo nome e mesmo ponto: um só
const byName = new Map<string, any[]>();
for (const r of ok) { const k = norm(r.nome); byName.set(k, [...(byName.get(k) || []), r]); }
const final: any[] = [];
for (const [, list] of byName) {
  const uniq: any[] = [];
  for (const r of list) if (!uniq.some(u => Math.abs(u.lat - r.lat) < 0.0004 && Math.abs(u.lng - r.lng) < 0.0004)) uniq.push(r);
  if (uniq.length > 1) uniq.forEach(r => { r.nome = `${r.nome} – ${r.bairro || r.rua}`; });
  final.push(...uniq);
}
const esc = (s: any) => `"${String(s ?? '').replace(/"/g, '""')}"`;
const lines = ['nome;categoria;palavras_chave;logradouro;numero;bairro;cidade;estado;cep;latitude;longitude;fonte;situacao'];
for (const r of final.sort((a, b) => a.nome.localeCompare(b.nome, 'pt'))) {
  lines.push([r.nome, r.atividade, r.tags, r.rua, r.numero.match(/^\d+/)[0], r.bairro, 'Assis Chateaubriand', 'PR', r.cep,
    r.lat.toFixed(6), r.lng.toFixed(6),
    `Receita Federal, CNPJ (dados abertos 2026-11; situação ATIVA, não conferido no local) · posição: IBGE/CNEFE 2022 (${r.how === 'exato' ? 'número exato' : 'número interpolado na rua'})`,
    'pronto'].map(esc).join(';'));
}
fs.writeFileSync(out, '﻿' + lines.join('\n') + '\n');
fs.writeFileSync(rel, JSON.stringify({ entrada: rows.length, ...stats, gravados: final.length }, null, 2));
console.log(JSON.stringify({ entrada: rows.length, ...stats, gravados: final.length }));
