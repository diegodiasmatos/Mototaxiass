/**
 * Funil anônimo de instalação e cadastro.
 *
 * Só contagens por dia + tipo de aparelho + navegador. Não guarda IP, conta,
 * identificador do aparelho nem nada que ligue o número a uma pessoa. O app
 * manda cada evento no máximo uma vez por aparelho por dia (controle no
 * navegador); o servidor ainda limita por IP para ninguém inflar o painel.
 *
 * Eventos do app (POST /api/metrics):
 *   baixar_visita     abriu a página /baixar
 *   instalar_toque    tocou em "Instalar o app"
 *   guia_iphone       viu o passo a passo do iPhone
 *   convite_aceito    aceitou o convite de instalação (Android/Chrome)
 *   convite_recusado  recusou o convite
 *   instalado         o navegador confirmou a instalação (Android/Chrome)
 *   app_aberto        abriu pelo ícone (modo app) — é como o iPhone "conta" a instalação
 *   cadastro_tela     abriu o formulário de cadastro
 * Eventos do servidor: cadastro_ok_passageiro, cadastro_ok_motorista e
 * cadastro_erro_<motivo> (senha_curta, email_invalido, cpf_invalido, termos,
 * email_existente, foto, limite, campos).
 */
import { db } from './db.ts';
import { ApiError, json, readBody, rateLimit } from './util.ts';
import { route, type Route } from './router.ts';

export const CLIENT_EVENTS = [
  'baixar_visita', 'instalar_toque', 'guia_iphone', 'convite_aceito', 'convite_recusado',
  'instalado', 'app_aberto', 'cadastro_tela',
] as const;

export function platformOf(ua: string): string {
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  if (/iPad/.test(ua)) return 'ipad';
  if (/Android/.test(ua)) return 'android';
  if (/Windows|Macintosh|Linux|CrOS/.test(ua)) return 'computador';
  return 'outro';
}

export function browserOf(ua: string): string {
  if (/Instagram|FBAN|FBAV|FB_IAB|TikTok|musical_ly|WhatsApp|Telegram|Kwai|Snapchat|LinkedInApp|Pinterest|Threads|BytedanceWebview|Line\//i.test(ua)
    || (/Android/.test(ua) && /; wv\)/.test(ua))) return 'app_embutido';
  if (/SamsungBrowser/.test(ua)) return 'samsung';
  if (/CriOS/.test(ua)) return 'chrome';
  if (/FxiOS|Firefox/.test(ua)) return 'firefox';
  if (/EdgiOS|EdgA|Edg\//.test(ua)) return 'edge';
  if (/MiuiBrowser|XiaoMi|UCBrowser|OPR\/|Opera|OPiOS|HeyTapBrowser|OppoBrowser|VivoBrowser|HuaweiBrowser|YaBrowser|DuckDuckGo|GSA\//i.test(ua)) return 'outro';
  if (/Chrome\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua) && /iPhone|iPad|iPod|Macintosh/.test(ua)) return 'safari';
  return 'outro';
}

/** Dia no horário de Brasília (AAAA-MM-DD). */
export function brDay(t = Date.now()): string {
  return new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** Soma 1 no contador do dia. Nunca derruba quem chamou. */
export function bumpMetric(event: string, ua: string) {
  try {
    db.prepare(`INSERT INTO app_metrics (day, event, platform, browser, n) VALUES (?, ?, ?, ?, 1)
      ON CONFLICT(day, event, platform, browser) DO UPDATE SET n = n + 1`)
      .run(brDay(), event.slice(0, 60), platformOf(ua), browserOf(ua));
  } catch (e: any) { console.error('[métricas]', e?.message); }
}

/** Funil dos últimos N dias, para a central. */
export function installFunnel(days: number) {
  const since = brDay(Date.now() - (days - 1) * 86_400_000);
  const rows = db.prepare(`SELECT event, platform, browser, SUM(n) AS n FROM app_metrics
    WHERE day >= ? GROUP BY event, platform, browser`).all(since) as any[];
  const totals: Record<string, number> = {};
  const byPlatform: Record<string, Record<string, number>> = {};
  const byBrowser: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    totals[r.event] = (totals[r.event] || 0) + r.n;
    (byPlatform[r.event] ||= {})[r.platform] = (byPlatform[r.event][r.platform] || 0) + r.n;
    (byBrowser[r.event] ||= {})[r.browser] = (byBrowser[r.event][r.browser] || 0) + r.n;
  }
  const daily = db.prepare(`SELECT day, event, SUM(n) AS n FROM app_metrics WHERE day >= ?
    GROUP BY day, event ORDER BY day`).all(since) as any[];
  const firstDay = (db.prepare('SELECT MIN(day) AS d FROM app_metrics').get() as any)?.d || null;
  // contas de verdade (independe do contador, que só começou agora)
  const sinceMs = Date.now() - days * 86_400_000;
  const users = db.prepare(`SELECT role, COUNT(*) AS total, SUM(created_at >= ?) AS recent FROM users
    WHERE role IN ('passenger','driver') GROUP BY role`).all(sinceMs) as any[];
  const accounts: Record<string, { total: number; recent: number }> = {};
  for (const u of users) accounts[u.role] = { total: u.total, recent: u.recent || 0 };
  const activeDrivers = (db.prepare(`SELECT COUNT(*) AS n FROM drivers WHERE status = 'approved'`).get() as any)?.n ?? null;
  return { days, since, first_day: firstDay, totals, by_platform: byPlatform, by_browser: byBrowser, daily, accounts, approved_drivers: activeDrivers };
}

export const metricsRoutes: Route[] = [
  route('POST /api/metrics', null, async ({ req, res, ip }) => {
    const b = await readBody(req, 2_000);
    const ev = String(b.event || '');
    if (!(CLIENT_EVENTS as readonly string[]).includes(ev)) throw new ApiError(400, 'Evento desconhecido.');
    // limite por IP: um aparelho manda poucos eventos por dia
    if (rateLimit(`metric:${ip}:${ev}`, 6, 60 * 60_000)) bumpMetric(ev, String(req.headers['user-agent'] || ''));
    json(res, 200, { ok: true });
  }),

  route('GET /api/admin/install-funnel', 'admin', ({ res, query }) => {
    const days = Math.min(365, Math.max(1, Number(query.get('days')) || 30));
    json(res, 200, installFunnel(days));
  }),
];
