import { haversineM, ApiError } from './util.ts';
import { getSetting, getSettingNum } from './db.ts';
import { mapboxEnabled, mapboxRoute, mapboxSearch, mapboxReverse } from './mapbox.ts';
import {
  googleEnabled, googleRoute, googleAutocomplete, googlePlaceDetails, googleReverse,
} from './google-maps.ts';
import { searchBase, nearestBase, referencePlaces, neighbourhoods } from './address-base.ts';
import { PARANA, PARANA_BBOX, SAO_PAULO, SANTA_CATARINA, MATO_GROSSO_DO_SUL, PARAGUAI, ARGENTINA } from './areas/parana.ts';
import { locateHouseNumber } from './house-number.ts';

const UA = 'VAIRO/1.0 (mototaxi em Assis Chateaubriand-PR; +https://assis-mototaxi.fly.dev)';

/**
 * Serviços públicos do OpenStreetMap (Nominatim e o OSRM de demonstração):
 * as políticas de uso pedem no máximo 1 consulta por segundo, identificação
 * do app e nada de autocompletar. Esta fila garante o intervalo para o
 * servidor inteiro; se a espera passar de ~3 s, a consulta é pulada (cai na
 * base local) em vez de sobrecarregar o serviço.
 */
let _osmNext = 0;
async function osmSlot(): Promise<boolean> {
  const t = Date.now();
  const at = Math.max(t, _osmNext);
  if (at - t > 3000) return false;
  _osmNext = at + 1100;
  if (at > t) await new Promise(r => setTimeout(r, at - t));
  return true;
}
/** Endereço de um ponto: guardado por 24 h (arredondado a ~10 m) para não repetir a consulta. */
const _revCache = new Map<string, { v: { text: string; exact: boolean }; exp: number }>();

export interface RouteResult {
  distance_m: number;
  duration_s: number;
  /** GeoJSON LineString coordinates [[lng,lat],...] */
  geometry: number[][];
  /** true quando calculado por estimativa (sem serviço de rotas) */
  estimated: boolean;
  /** quem calculou: google | mapbox | osrm | estimativa */
  provider: 'google' | 'mapbox' | 'osrm' | 'estimativa';
  /** modo de deslocamento realmente usado (só o Google tem perfil de moto) */
  mode: 'two_wheeler' | 'drive' | 'estimativa';
  /** true quando o Google não tinha rota de moto para o trajeto e usou a de carro */
  mode_fallback?: boolean;
}

export interface GeoPoint { lat: number; lng: number; text?: string }

function offline(): boolean { return process.env.GEO_OFFLINE === '1'; }

/**
 * Rota real por vias.
 *
 * 1º Google Routes API em modo motocicleta, quando há chave configurada;
 * 2º Mapbox Directions API (perfil driving), quando há token configurado;
 * 3º OSRM (perfil driving) quando nenhum dos dois responde;
 * 4º estimativa haversine × 1.3, sempre marcada como estimativa.
 *
 * O resultado diz quem calculou e em que modo — a interface mostra isso em
 * vez de apresentar rota de carro como se fosse de moto.
 */
export async function route(from: GeoPoint, to: GeoPoint): Promise<RouteResult> {
  if (!offline() && googleEnabled()) {
    try {
      const g = await googleRoute(from, to);
      if (g) {
        return {
          distance_m: g.distance_m,
          duration_s: g.duration_s,
          geometry: g.geometry,
          estimated: false,
          provider: 'google',
          mode: g.mode === 'TWO_WHEELER' ? 'two_wheeler' : 'drive',
          mode_fallback: g.fellBackToDrive,
        };
      }
    } catch { /* cai para o Mapbox/OSRM */ }
  }

  if (!offline() && mapboxEnabled()) {
    try {
      const m = await mapboxRoute(from, to);
      if (m) {
        return {
          distance_m: m.distance_m,
          duration_s: m.duration_s,
          geometry: m.geometry,
          estimated: false,
          provider: 'mapbox',
          mode: 'drive',
        };
      }
    } catch { /* cai para OSRM */ }
  }

  // OSRM público (demonstração): 1 consulta/s; com OSRM_BASE próprio, sem fila
  if (!offline() && (process.env.OSRM_BASE || await osmSlot())) {
    try {
      const base = process.env.OSRM_BASE || 'https://router.project-osrm.org';
      const url = `${base}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}` +
        `?overview=full&geometries=geojson&alternatives=false`;
      const r = await fetch(url, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(5000),
      });
      if (r.ok) {
        const data: any = await r.json();
        const rt = data?.routes?.[0];
        if (rt && Number.isFinite(rt.distance)) {
          return {
            distance_m: Math.round(rt.distance),
            duration_s: Math.round(rt.duration),
            geometry: rt.geometry?.coordinates ?? [],
            estimated: false,
            provider: 'osrm',
            mode: 'drive',
          };
        }
      }
    } catch { /* cai na estimativa */ }
  }

  const straight = haversineM(from.lat, from.lng, to.lat, to.lng);
  const dist = Math.round(straight * 1.3);
  return {
    distance_m: dist,
    duration_s: Math.round(dist / (25000 / 3600)), // ~25 km/h urbano
    geometry: [[from.lng, from.lat], [to.lng, to.lat]],
    estimated: true,
    provider: 'estimativa',
    mode: 'estimativa',
  };
}

/** Pontos de referência locais de Assis Chateaubriand (sempre pesquisáveis). */
const LOCAL_PLACES: { name: string; lat: number; lng: number; tags?: string }[] = [
  { name: 'Centro', lat: -24.4156, lng: -53.5216, tags: 'centro praça matriz' },
  { name: 'Rodoviária Municipal', lat: -24.4190, lng: -53.5180, tags: 'rodoviaria onibus terminal' },
  { name: 'Hospital Municipal', lat: -24.4120, lng: -53.5250, tags: 'hospital pronto socorro upa saude' },
  { name: 'Lago Municipal', lat: -24.4080, lng: -53.5160, tags: 'lago parque lazer' },
  { name: 'Prefeitura Municipal', lat: -24.4147, lng: -53.5203, tags: 'prefeitura paço municipal' },
  { name: 'Jardim Paraná', lat: -24.4230, lng: -53.5150, tags: 'bairro jardim parana' },
  { name: 'Jardim Europa', lat: -24.4190, lng: -53.5120, tags: 'bairro jardim europa' },
  { name: 'Jardim América', lat: -24.3970, lng: -53.5123, tags: 'bairro jardim america' },
  { name: 'Jardim Progresso', lat: -24.3852, lng: -53.5195, tags: 'bairro jardim progresso' },
  { name: 'Jardim Mônaco', lat: -24.4240, lng: -53.5190, tags: 'bairro jardim monaco' },
];

export interface GeoSearchResult {
  text: string;
  /** coordenada; ausente (NaN → null) nas sugestões do Google até a pessoa escolher uma */
  lat: number;
  lng: number;
  /** metros até o centro da cidade — usado para ordenar e avisar o usuário */
  distance_m: number;
  in_coverage: boolean;
  source: 'local' | 'osm' | 'mapbox' | 'google';
  /** o que é: bairro, ponto de referência, rua ou endereço vindo de serviço externo */
  kind?: 'bairro' | 'local' | 'rua' | 'endereco' | 'google';
  approx?: boolean;
  /** sugestão do Google: identificador do lugar, resolvido em /api/geo/place */
  place_id?: string;
  /** sugestão do Google: endereço resumido mostrado sob o nome */
  secondary?: string;
  /** true quando a coordenada ainda precisa ser buscada (ao escolher) */
  needs_details?: boolean;
  /** presentes quando a busca foi "rua + número" na base local */
  street?: string;
  number?: string;
  /** exato = ponto conhecido; localizado = posição do número vinda do
   *  Google/Mapbox; interpolado = entre dois números conhecidos;
   *  centro = centro da rua (o app pede ajuste do pino) */
  number_how?: 'exato' | 'localizado' | 'interpolado' | 'centro';
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function decorate(text: string, lat: number, lng: number,
  source: GeoSearchResult['source'], near?: GeoPoint | null): GeoSearchResult {
  // distância até quem procura (Paraná inteiro) ou até o centro da cidade
  const cLat = near?.lat ?? getSettingNum('center_lat'), cLng = near?.lng ?? getSettingNum('center_lng');
  const distance_m = Math.round(haversineM(lat, lng, cLat, cLng));
  return { text, lat, lng, distance_m, in_coverage: inCoverage(lat, lng), source };
}

// ---------------------------------------------------------------
// Área de atendimento
// ---------------------------------------------------------------

/**
 * `coverage_mode` (central → Configurações):
 *  - estado: qualquer ponto dentro do Paraná (contorno oficial do IBGE);
 *  - raio:   até `coverage_radius_km` do centro da cidade (como era antes).
 */
export function coverageMode(): 'estado' | 'raio' {
  return getSetting('coverage_mode') === 'raio' ? 'raio' : 'estado';
}

/** Ponto dentro de um anel [lng, lat][] (raio cruzando as arestas). */
function inRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolys(lat: number, lng: number, polys: number[][][][]): boolean {
  return polys.some(poly => inRing(lng, lat, poly[0]) && !poly.slice(1).some(hole => inRing(lng, lat, hole)));
}

/** Distância (km) do ponto até a borda mais próxima dos polígonos (0 se dentro). */
function distToPolysKm(lat: number, lng: number, polys: number[][][][]): number {
  if (inPolys(lat, lng, polys)) return 0;
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;
  let best = Infinity;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j][0] - lng) * kx, ay = (ring[j][1] - lat) * ky;
      const bx = (ring[i][0] - lng) * kx, by = (ring[i][1] - lat) * ky;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

/**
 * Dentro do Paraná? O contorno disponível (1:50 mi) é simplificado, então:
 *  - fora sempre: Paraguai e Argentina (fronteira mais precisa, 1:10 mi);
 *  - dentro do contorno: sim;
 *  - litoral (baías, ilhas como a Ilha do Mel): até 12 km do contorno, fora de SP e SC;
 *  - demais divisas: até 3,5 km do contorno, fora de MS (cidades coladas na divisa,
 *    como União da Vitória/Porto União, podem ficar dos dois lados).
 */
export function inParana(lat: number, lng: number): boolean {
  const [minLng, minLat, maxLng, maxLat] = PARANA_BBOX;
  if (lng < minLng - 0.15 || lng > maxLng + 0.15 || lat < minLat - 0.15 || lat > maxLat + 0.15) return false;
  if (inPolys(lat, lng, PARAGUAI) || inPolys(lat, lng, ARGENTINA)) return false;
  const d = distToPolysKm(lat, lng, PARANA);
  if (d === 0) return true;
  if (lng > -49.2 && d <= 12) return !inPolys(lat, lng, SAO_PAULO) && !inPolys(lat, lng, SANTA_CATARINA);
  return d <= 3.5 && !inPolys(lat, lng, MATO_GROSSO_DO_SUL);
}

/** O ponto está na área de atendimento configurada? */
export function inCoverage(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (coverageMode() === 'estado' && PARANA.length) return inParana(lat, lng);   // sem contorno carregado: usa o raio
  const cLat = getSettingNum('center_lat'), cLng = getSettingNum('center_lng');
  return haversineM(lat, lng, cLat, cLng) <= getSettingNum('coverage_radius_km') * 1000;
}

/** Nome da área para as mensagens ("Paraná" ou a cidade). */
export function coverageName(): string {
  return coverageMode() === 'estado' && PARANA.length ? 'Paraná' : getSetting('city_name');
}

/**
 * Busca de endereços priorizando a cidade atendida.
 *
 * A V1 usava apenas `viewbox` do Nominatim (±25 km), o que trazia resultados de
 * municípios vizinhos (Cafelândia, Tupãssi, Palotina…) sem qualquer ordenação —
 * o passageiro escolhia "Rodoviária" e recebia a de outra cidade. Agora:
 *  1. pontos de referência locais entram sempre;
 *  2. o Google (quando há chave) sugere lojas, locais e ruas pelo nome, só
 *     dentro da área atendida — inclusive junto com os resultados da base;
 *  3. o Mapbox (quando há token) busca só dentro da caixa da área atendida;
 *  4. a consulta ao Nominatim é feita com o nome da cidade anexado;
 *  5. os resultados de fora da área de cobertura vão para o fim, marcados
 *     como fora de área.
 *
 * `sessionToken` identifica a digitação de uma pessoa: o Google cobra a
 * digitação + a escolha como uma sessão só.
 */
export async function searchAddress(q: string, sessionToken?: string, deep = false,
  nearIn?: GeoPoint | null): Promise<GeoSearchResult[]> {
  const cLat = getSettingNum('center_lat'), cLng = getSettingNum('center_lng');
  // Paraná inteiro: a busca prioriza onde a pessoa está (GPS, embarque ou mapa);
  // longe da cidade-sede, a base local (ruas de Assis) não entra.
  const near = nearIn && coverageMode() === 'estado' && inCoverage(nearIn.lat, nearIn.lng) ? nearIn : null;
  const nearCity = !near || haversineM(near.lat, near.lng, cLat, cLng) <= (getSettingNum('coverage_radius_km') + 15) * 1000;
  const dec = (t: string, la: number, ln: number, src: GeoSearchResult['source']) => decorate(t, la, ln, src, near);
  const cityFull = getSetting('city_name');              // "Assis Chateaubriand - PR"
  const cityName = cityFull.split('-')[0].trim();        // "Assis Chateaubriand"
  const qn = normalize(q);
  const results: GeoSearchResult[] = [];

  // 1) base local de endereços (todas as ruas/bairros/locais da cidade,
  //    importados do OpenStreetMap). Instantânea e completa; quando tem
  //    resultado suficiente, nem precisamos de serviço externo.
  for (const hit of nearCity ? searchBase(q) : []) {
    const label = hit.kind === 'rua' ? hit.name
      : hit.kind === 'bairro' ? `${hit.name} (bairro)` : hit.name;
    const line = [
      label + (hit.number ? `, ${hit.number}` : ''),
      hit.detail,
      cityName,
    ].filter(Boolean).join(', ');
    const item = dec(line, hit.lat, hit.lng, 'local');
    item.kind = hit.kind;
    if (hit.number) {
      item.street = hit.name;
      item.number = hit.number;
      item.number_how = hit.number_how;
      // só o ponto conhecido dispensa ajuste; interpolado/centro são aproximados
      item.approx = hit.number_how !== 'exato';
    }
    results.push(item);
  }
  const baseHits = results.length;

  // 1a) Número de casa sem ponto confirmado: pergunta a quem conhece
  //     numeração (Google, depois Mapbox). Só para a rua mais provável — a
  //     primeira da lista dentro da área — para não multiplicar chamadas.
  if (!offline()) {
    const alvo = results.find(x => x.number && x.street && x.in_coverage && x.number_how !== 'exato');
    if (alvo) {
      const loc = await locateHouseNumber(alvo.street!, Number(alvo.number), alvo);
      if (loc) {
        const exato = dec(alvo.text, loc.lat, loc.lng, 'local');
        Object.assign(alvo, {
          lat: exato.lat, lng: exato.lng, distance_m: exato.distance_m,
          in_coverage: exato.in_coverage, number_how: 'localizado', approx: false,
        });
      }
    }
  }

  // 1b) pontos de referência embutidos (úteis enquanto a base não foi baixada)
  for (const p of LOCAL_PLACES) {
    const hay = normalize(`${p.name} ${p.tags || ''}`);
    if (qn.length >= 2 && (hay.includes(qn) || qn.split(/\s+/).every(w => w.length < 3 || hay.includes(w)))) {
      // já listado pela base com o MESMO nome (não basta começar igual:
      // "Centro de Eventos" não é o bairro Centro)
      if (results.some(x => normalize(x.text).split(',')[0].replace(/\s*\(bairro\)$/, '') === normalize(p.name))) continue;
      const item = dec(`${p.name}, ${cityName}`, p.lat, p.lng, 'local');
      item.kind = /\bbairro\b/.test(p.tags || '') || p.name === 'Centro' ? 'bairro' : 'local';
      if (item.kind === 'bairro') item.approx = true;
      // nome digitado por inteiro ("centro"): vai para o topo da lista
      if (normalize(p.name) === qn) results.unshift(item); else results.push(item);
    }
  }

  // 1c) Google Places: lojas, locais e ruas pelo nome, só na área atendida.
  //     A coordenada é buscada quando a pessoa escolhe (/api/geo/place).
  //     "Rua + número" já resolvido pela base não precisa dele.
  const ordered = () =>
    [...results.filter(x => x.in_coverage), ...results.filter(x => !x.in_coverage)];
  if (!offline() && googleEnabled() && !results.some(x => x.number)) {
    try {
      const preds = await googleAutocomplete(q, sessionToken, undefined, near);
      // Com o Google respondendo, os estabelecimentos vêm DELE: os da base
      // (cadastro da central, lote da Receita, OpenStreetMap) só aparecem
      // quando o Google falha, passa do teto do mês ou não acha nada.
      // Ruas e bairros da base continuam.
      const baseKept = results.filter(x => x.kind !== 'local');
      const fromGoogle: GeoSearchResult[] = [];
      for (const p of preds ?? []) {
        // mesmo nome de algo que a base já listou: não repete
        const pn = normalize(p.text);
        if (baseKept.some(x => normalize(x.text).split(',')[0].replace(/\s*\(bairro\)$/, '') === pn)) continue;
        fromGoogle.push({
          text: p.text, secondary: p.secondary,
          lat: NaN, lng: NaN, distance_m: 0, in_coverage: true,
          source: 'google', kind: 'google', place_id: p.place_id, needs_details: true,
        });
      }
      if (fromGoogle.length) {
        const base = [...baseKept.filter(x => x.in_coverage), ...baseKept.filter(x => !x.in_coverage)];
        // a lista tem 8 linhas: a base não pode ocupar todas e esconder as lojas
        const keepLocal = Math.max(8 - fromGoogle.length, Math.min(4, base.length));
        return [...base.slice(0, keepLocal), ...fromGoogle].slice(0, 8);
      }
    } catch { /* Google fora do ar: segue com a base e os outros serviços */ }
  }

  // A base achou algo: devolve NA HORA. Esperar serviço externo aqui é o que
  // deixava a busca lenta — e o Nominatim ainda podia chutar outra cidade.
  // O que está dentro da área atendida vem primeiro (a rua de mesmo nome de
  // um distrito distante não pode esconder a da cidade).
  if (baseHits >= 1) return ordered().slice(0, 8);

  // 2) Mapbox Geocoding: ruas, números e bairros, já com a coordenada e
  //    limitado à caixa da área atendida.
  if (!offline() && mapboxEnabled()) {
    try {
      const found = await mapboxSearch(q, near);
      if (found?.length) {
        for (const p of found) {
          // mesmo ponto que um local já listado: não repete
          if (results.some(x => haversineM(x.lat, x.lng, p.lat, p.lng) < 40)) continue;
          const item = dec(p.text, p.lat, p.lng, 'mapbox');
          item.kind = 'endereco';
          // bairro/localidade: o pino cai no centro da área, não num endereço
          if (!p.exact) item.approx = true;
          results.push(item);
        }
        // com o Mapbox respondendo, basta ele + os pontos locais; mantém a
        // ordem de relevância e manda o que ficou fora da área para o fim
        // (a caixa de busca é um quadrado; a cobertura, um círculo)
        return [...results.filter(x => x.in_coverage), ...results.filter(x => !x.in_coverage)]
          .slice(0, 8);
      }
    } catch { /* cai para o OSM abaixo */ }
  }

  // 3) Nominatim (OpenStreetMap), com a cidade no texto da consulta — SÓ quando
  //    a pessoa pede ("Buscar no OpenStreetMap" / Enter). A política do
  //    Nominatim público proíbe usá-lo como autocompletar (a cada letra).
  if (!offline() && deep && await osmSlot()) {
    const base = process.env.NOMINATIM_BASE || 'https://nominatim.openstreetmap.org';
    const d = 0.22;
    const attempts = nearCity ? [
      // consulta ancorada na cidade — evita o vizinho com nome parecido
      `${base}/search?format=jsonv2&limit=8&countrycodes=br&addressdetails=1` +
      `&q=${encodeURIComponent(`${q}, ${cityName}, Paraná`)}`,
      // reserva: dentro da caixa geográfica, caso a consulta ancorada falhe
      `${base}/search?format=jsonv2&limit=8&countrycodes=br&addressdetails=1&bounded=1` +
      `&viewbox=${cLng - d},${cLat - d},${cLng + d},${cLat + d}&q=${encodeURIComponent(q)}`,
    ] : [
      // outra cidade do Paraná: perto de quem procura, depois o estado todo
      `${base}/search?format=jsonv2&limit=8&countrycodes=br&addressdetails=1&bounded=1` +
      `&viewbox=${near!.lng - d},${near!.lat - d},${near!.lng + d},${near!.lat + d}&q=${encodeURIComponent(q)}`,
      `${base}/search?format=jsonv2&limit=8&countrycodes=br&addressdetails=1` +
      `&q=${encodeURIComponent(`${q}, Paraná`)}`,
    ];
    for (const [i, url] of attempts.entries()) {
      try {
        if (i > 0 && !await osmSlot()) break;
        const r = await fetch(url, {
          headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' },
          // curto de propósito: é só reserva — melhor "nada encontrado" rápido
          // do que o passageiro olhando um spinner por 12 segundos
          signal: AbortSignal.timeout(3500),
        });
        if (!r.ok) continue;
        const data = await r.json() as any[];
        if (!Array.isArray(data)) continue;
        for (const p of data) {
          const lat = Number(p.lat), lng = Number(p.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          const a = p.address || {};
          const line = [
            p.name || a.road || a.suburb,
            a.house_number,
            a.suburb || a.neighbourhood,
            a.city || a.town || a.village || a.municipality,
          ].filter(Boolean).join(', ') || String(p.display_name).split(',').slice(0, 3).join(',');
          const item = dec(line, lat, lng, 'osm');
          item.kind = 'endereco';
          // evita duplicados muito próximos (mesmo ponto vindo das duas consultas)
          if (results.some(x => haversineM(x.lat, x.lng, lat, lng) < 40)) continue;
          results.push(item);
        }
        // a primeira consulta já trouxe resultados dentro da área: basta
        if (results.some(x => x.in_coverage)) break;
      } catch { /* tenta a próxima */ }
    }
  }

  // 4) ordena só o que veio de fora (OSM): dentro da área primeiro, depois
  //    pela distância ao centro. Os resultados da base local mantêm a ordem
  //    de relevância da busca.
  const localPart = results.filter(x => x.source !== 'osm');
  const osmPart = results.filter(x => x.source === 'osm').sort((a, b) =>
    (a.in_coverage === b.in_coverage ? 0 : a.in_coverage ? -1 : 1) || a.distance_m - b.distance_m);

  return [...localPart, ...osmPart].slice(0, 8);
}

/**
 * Sugestões para antes de digitar: pontos de referência e bairros que
 * EXISTEM na base local (ou cadastrados pela central). Sem base baixada,
 * usa só os pontos embutidos no código.
 */
export function searchSuggestions(): { referencias: GeoSearchResult[]; bairros: GeoSearchResult[] } {
  const cityName = getSetting('city_name').split('-')[0].trim();
  const fmt = (name: string, detail: string | null) => [name, detail, cityName].filter(Boolean).join(', ');
  const referencias = referencePlaces().map(h => {
    const it = decorate(fmt(h.name, h.detail), h.lat, h.lng, 'local');
    it.kind = 'local';
    return it;
  });
  const bairros = neighbourhoods().map(h => {
    const it = decorate(fmt(`${h.name} (bairro)`, h.detail), h.lat, h.lng, 'local');
    it.kind = 'bairro';
    it.approx = true;                   // o pino cai no centro do bairro
    return it;
  });
  // "Centro" e demais pontos embutidos entram quando a base não os tem
  for (const p of LOCAL_PLACES) {
    const isBairro = /\bbairro\b/.test(p.tags || '') || p.name === 'Centro';
    const list = isBairro ? bairros : referencias;
    if (list.some(x => normalize(x.text).startsWith(normalize(p.name)))) continue;
    if (!isBairro && neighbourhoods().length + referencePlaces().length > 0) continue;
    const it = decorate(isBairro ? fmt(`${p.name} (bairro)`, null) : fmt(p.name, null), p.lat, p.lng, 'local');
    it.kind = isBairro ? 'bairro' : 'local';
    if (isBairro) it.approx = true;
    list.push(it);
  }
  bairros.sort((a, b) => a.text.localeCompare(b.text, 'pt-BR'));
  return {
    referencias: referencias.filter(x => x.in_coverage),
    bairros: bairros.filter(x => x.in_coverage),
  };
}

/**
 * Converte a sugestão do Google escolhida em coordenada, já medindo a área
 * de cobertura. `label` é o nome que a pessoa viu na lista (vem do navegador
 * e volta só para ela): o Google não é pago de novo pelo nome.
 */
export async function resolvePlace(placeId: string, sessionToken?: string, label?: string):
  Promise<GeoSearchResult> {
  if (offline() || !googleEnabled()) {
    throw new ApiError(503, 'A busca por nome não está disponível agora. Tente a rua + bairro.');
  }
  let place;
  try {
    place = await googlePlaceDetails(placeId, sessionToken);
  } catch {
    throw new ApiError(502, 'Não conseguimos localizar esse lugar agora. Tente de novo ou marque no mapa.');
  }
  if (!place) throw new ApiError(404, 'Não conseguimos localizar esse lugar. Tente outro.');
  const name = (label || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const address = place.address.split(',').slice(0, 2).join(',').replace(/\s+/g, ' ').trim();
  const text = name && address && !normalize(address).startsWith(normalize(name))
    ? `${name} — ${address}` : (name || address || 'Local escolhido');
  const item = decorate(text.slice(0, 200), place.lat, place.lng, 'google');
  item.place_id = placeId;
  return item;
}

/**
 * Reverse geocoding. Quando o serviço não responde, devolve as coordenadas de
 * forma explícita — nunca inventa um endereço que o usuário possa confundir
 * com o real (`exact: false` sinaliza isso à interface).
 */
export async function reverseGeocode(lat: number, lng: number):
  Promise<{ text: string; exact: boolean }> {
  if (!offline() && googleEnabled()) {
    try {
      const g = await googleReverse(lat, lng);
      if (g) return g;
    } catch { /* cai para o Mapbox/Nominatim */ }
  }
  if (!offline() && mapboxEnabled()) {
    try {
      const m = await mapboxReverse(lat, lng);
      if (m) return m;
    } catch { /* cai para o Nominatim */ }
  }
  const ck = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const hit = _revCache.get(ck);
  if (hit && hit.exp > Date.now()) return hit.v;
  if (!offline() && await osmSlot()) {
    try {
      const base = process.env.NOMINATIM_BASE || 'https://nominatim.openstreetmap.org';
      const url = `${base}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`;
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' },
        signal: AbortSignal.timeout(6000),
      });
      if (r.ok) {
        const data: any = await r.json();
        const a = data?.address || {};
        const city = a.city || a.town || a.village;
        let out: { text: string; exact: boolean } | null = null;
        if (a.road) {
          out = { text: [a.road, a.house_number, a.suburb || a.neighbourhood, city].filter(Boolean).join(', '), exact: true };
        } else {
          // sem rua (praça, terreno, área sem nome no mapa): referência mais
          // próxima, marcada como aproximada — nunca só "Assis Chateaubriand"
          const near = nearestBase(lat, lng);
          const place = data?.name || (near ? `Perto de ${near.name}` : (a.suburb || a.neighbourhood) ? 'Ponto no mapa' : null);
          if (place) out = { text: [place, a.suburb || a.neighbourhood, city].filter(Boolean).join(', '), exact: false };
        }
        if (out) {
          if (_revCache.size > 5000) _revCache.clear();
          _revCache.set(ck, { v: out, exp: Date.now() + 24 * 3600_000 });
          return out;
        }
      }
    } catch { /* fallback */ }
  }
  // Serviços externos indisponíveis: rua mais próxima da base local,
  // claramente marcada como aproximada — nunca um endereço inventado.
  const near = nearestBase(lat, lng);
  if (near) {
    return { text: `Perto de ${near.name} (±${near.dist_m} m)`, exact: false };
  }
  return { text: `Ponto no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`, exact: false };
}

/** Valida que o ponto está dentro da área de cobertura configurada. */
export function assertInCoverage(p: GeoPoint, label: string): void {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng) ||
      Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) {
    throw new ApiError(400, `Coordenadas inválidas em ${label}.`);
  }
  if (!inCoverage(p.lat, p.lng)) {
    throw new ApiError(422, `O ponto de ${label} está fora da área de atendimento (${coverageName()}).`);
  }
}
