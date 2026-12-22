/**
 * Busca "esperta" do robô do WhatsApp: entende o que o cliente escreve do
 * jeito dele ("quero ir pra cidade de Tupanci", "me leva no centro de
 * cascavél") e sugere lugares mesmo com o nome errado.
 *
 *  - limpa o começo da frase ("quero ir para", "me leva no", "cidade de"…);
 *  - reconhece cidades do Paraná pelo SOM do nome (Tupanci → Tupãssi,
 *    Cascavél → Cascavel), com tolerância a erro de digitação;
 *  - o resto da frase (ex.: a rua) é procurado dentro da cidade reconhecida.
 */
import { MUNICIPIOS_PR } from '../areas/municipios-pr.ts';

const deaccent = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Tira o "quero ir para…" do começo e enfeites do fim. */
export function cleanQuery(raw: string): string {
  let s = String(raw || '').replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, ' ').replace(/\s+/g, ' ').trim();
  const lead = /^(?:(?:oi|ol[aá]|bom dia|boa tarde|boa noite)[,!.\s]+)?(?:eu\s+)?(?:quero|queria|preciso|gostaria de|vou|vamos|t[oô] indo|estou indo|me leva(?:r)?|leva(?:r)?\s+eu|me busca(?:r)?|ir)\s*(?:ir\s*)?(?:para|pra|pro|at[eé]|no|na|em|ao|a)?\s*/i;
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(lead, '')
      .replace(/^(?:para|pra|pro|at[eé]|no|na|em|ao|o|a)\s+/i, '')
      .replace(/^(?:a\s+)?(?:cidade|munic[ií]pio)\s+(?:de|do|da)\s+/i, '')
      .trim();
    if (s === before) break;
  }
  return s.replace(/\s*(?:por favor|pfv|pf|obrigad[oa])[.!]*$/i, '').replace(/[?!.,;]+$/g, '').trim() || String(raw || '').trim();
}

/** Chave "pelo som" em português: Tupanci e Tupãssi viram a mesma coisa. */
export function soundKey(s: string): string {
  let t = deaccent(String(s).toLowerCase()).replace(/[^a-z ]/g, ' ');
  t = t.replace(/eau|au|ou/g, 'o').replace(/ch|sh/g, 'x').replace(/lh/g, 'l').replace(/nh/g, 'n').replace(/qu/g, 'k').replace(/gu([ei])/g, 'g$1')
    .replace(/c([ei])/g, 's$1').replace(/ç/g, 's').replace(/c/g, 'k').replace(/z/g, 's').replace(/ss+/g, 's')
    .replace(/w/g, 'v').replace(/y/g, 'i').replace(/ph/g, 'f').replace(/h/g, '')
    .replace(/([aeiou])[nm](?=[^aeiou ]|$)/g, '$1')       // nasal: "an" antes de consoante = "ã"
    .replace(/(.)\1+/g, '$1')
    .replace(/\s+/g, ' ').trim();
  return t;
}

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

const CITIES = MUNICIPIOS_PR.map(([name, lat, lng]) => ({ name, lat, lng, key: soundKey(name), plain: deaccent(name.toLowerCase()) }));
const STOP = new Set(['rua', 'r', 'av', 'avenida', 'centro', 'perto', 'casa', 'do', 'da', 'de', 'dos', 'das', 'no', 'na', 'em', 'e']);

export interface CityMatch { name: string; lat: number; lng: number; score: number; whole: boolean; rest: string }

/**
 * Cidades do Paraná que o texto parece citar (melhores primeiro).
 * `whole`: o texto todo é a cidade ("tupanci"); senão, `rest` é o que sobrou
 * (ex.: "rua das flores" em "rua das flores tupãssi").
 */
export function matchCities(raw: string, limit = 3): CityMatch[] {
  const cq = cleanQuery(raw);
  const words = deaccent(cq.toLowerCase()).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const best = new Map<string, CityMatch>();
  for (let size = Math.min(4, words.length); size >= 1; size--) {
    for (let i = 0; i + size <= words.length; i++) {
      const win = words.slice(i, i + size);
      if (size === 1 && STOP.has(win[0])) continue;
      const phrase = win.join(' ');
      const key = soundKey(phrase);
      if (key.replace(/ /g, '').length < 4) continue;
      const tol = key.length >= 13 ? 3 : key.length >= 9 ? 2 : key.length >= 5 ? 1 : 0;
      for (const c of CITIES) {
        const d = c.plain === phrase ? 0 : lev(key, c.key);
        if (d > tol) continue;
        const rest = [...words.slice(0, i), ...words.slice(i + size)].filter(w => !['de', 'do', 'da', 'em', 'no', 'na', 'cidade'].includes(w)).join(' ');
        const score = d + (size < words.length ? 0.5 : 0);
        const prev = best.get(c.name);
        if (!prev || score < prev.score) best.set(c.name, { name: c.name, lat: c.lat, lng: c.lng, score, whole: size === words.length, rest });
      }
    }
  }
  return [...best.values()].sort((a, b) => a.score - b.score).slice(0, limit);
}

/** Outras formas de procurar quando a busca não acha nada. */
export function fallbackQueries(raw: string): string[] {
  const cq = cleanQuery(raw);
  const out = new Set<string>();
  const noNum = cq.replace(/\b(n[ºo°]?\s*)?\d+\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (noNum && noNum !== cq) out.add(noNum);
  const noPrefix = noNum.replace(/^(rua|r\.?|avenida|av\.?|travessa|tv\.?|rodovia|estrada)\s+/i, '').trim();
  if (noPrefix && noPrefix !== noNum) out.add(noPrefix);
  const words = noPrefix.split(' ').filter(w => w.length > 2);
  if (words.length > 3) out.add(words.slice(-3).join(' '));
  return [...out].filter(q => q.length >= 3).slice(0, 3);
}
