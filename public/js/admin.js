/* VAIRO — central administrativa */
'use strict';

const S = { user: null, section: 'dashboard', testMode: false };
const main = () => $('#admin-main');

init();

async function init() {
  renderBrand($('#brand'), 'Central Administrativa');
  $('#auth-hero').innerHTML = `${LOGO_SVG}<h1>Central Administrativa</h1><p>VAIRO</p>`;

  $('#form-login').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withLoading(e.target.querySelector('button[type=submit]'), async () => {
      const r = await api('/api/auth/login', {
        method: 'POST', body: { email: f.get('email'), password: f.get('password') },
      });
      if (r.user.role !== 'admin') throw new Error('Esta conta não é de administrador.');
      S.user = r.user;
      enter();
    }).catch(() => { });
  };

  try {
    const me = await api('/api/me');
    if (me.user.role !== 'admin') throw new Error();
    S.user = me.user;
    setNotifBadge(me.unread);
    enter();
  } catch {
    $('#login-wrap').hidden = false;
  }
}

function enter() {
  $('#login-wrap').hidden = true;
  $('#admin-wrap').hidden = false;
  $('#btn-notifs').hidden = false;
  $('#btn-logout').hidden = false;
  $('#btn-notifs').onclick = openNotifications;
  $('#btn-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => { });
    location.reload();
  };

  $$('.sidebar button').forEach(b => b.onclick = () => {
    if (b.dataset.href) { location.href = b.dataset.href; return; }   // página à parte (VAIRO Empresas)
    $$('.sidebar button').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    go(b.dataset.sec);
  });

  connectSSE({
    notification: n => {
      notifBanner(n); browserNotify(n.title, n.body || '');
      if (['dashboard', 'issues'].includes(S.section)) go(S.section);
    },
  });
  refreshPushSubscription();
  window.vairoLinkHandler = sec => {
    if (!SECTIONS[sec]) sec = 'dashboard';
    $$('.sidebar button').forEach(x => x.classList.toggle('active', x.dataset.sec === sec));
    go(sec);
  };
  const first = location.hash.slice(1);
  if (first && SECTIONS[first]) { window.vairoLinkHandler(first); history.replaceState(null, '', location.pathname); }
  else go('dashboard');
}

const SECTIONS = {
  dashboard: secDashboard, drivers: secDrivers, passengers: secPassengers,
  rides: secRides, finance: secFinance, issues: secIssues,
  payments: secPayments, maps: secMaps, settings: secSettings,
  audit: secAudit, support: secSupport, privacy: secPrivacy, announcements: secAnnouncements,
  whatsapp: secWhatsapp, coupons: secCoupons, installs: secInstalls,
};

function go(sec) {
  S.section = sec;
  main().innerHTML = '<div class="spinner"></div>';
  (SECTIONS[sec] || secDashboard)().catch(e => {
    main().innerHTML = `<div class="empty"><div class="eico">⚠️</div>${escapeHtml(e.message)}
      <br><button class="btn btn-outline btn-sm mt" onclick="go('${sec}')">Tentar de novo</button></div>`;
  });
}

function testBanner(on) {
  if (on && S.testBlocked) {
    return `<div class="testbar">💵 SÓ DINHEIRO POR ENQUANTO — Pix e cartão ficam desligados no app publicado
      até o Mercado Pago ser configurado em 💳 Pagamentos.</div>`;
  }
  return on ? `<div class="testbar">🧪 PAGAMENTOS EM MODO DE TESTE — nenhum valor real é movimentado.
    Configure MP_ACCESS_TOKEN para operar de verdade.</div>` : '';
}

/* ============ dashboard ============ */
async function secDashboard() {
  const { totals: t, series } = await api('/api/admin/dashboard');
  S.testMode = t.test_mode;
  S.testBlocked = !!t.test_blocked;
  const stat = (v, l, cls = '') => `<div class="stat"><div class="sv ${cls}">${v}</div><div class="sl">${l}</div></div>`;
  const days = Object.entries(series);
  const maxRides = Math.max(1, ...days.map(([, d]) => d.rides));
  const maxGross = Math.max(1, ...days.map(([, d]) => d.gross));
  const bars = (key, max, money) => days.map(([k, d]) => `
    <div class="bar" title="${k}: ${money ? fmt.money(d[key]) : d[key]}">
      <i style="height:${Math.round(d[key] / max * 100)}%"></i><b>${k.slice(8)}</b>
    </div>`).join('');

  main().innerHTML = `
    ${testBanner(t.test_mode)}
    <h2 class="mb">📊 Visão geral</h2>

    <h3 class="mb">Operação de hoje</h3>
    <div class="stat-grid">
      ${stat(t.rides_today, 'Corridas solicitadas hoje')}
      ${stat(t.rides_today_completed, 'Concluídas hoje')}
      ${stat(t.rides_today_cancelled, 'Canceladas hoje')}
      ${stat(t.rides_active, 'Em andamento agora')}
      ${stat(t.rides_awaiting_payment, 'Aguardando pagamento')}
      ${stat(t.drivers_available, 'Mototaxistas disponíveis')}
      ${stat(t.drivers_on_ride, 'Em corrida')}
      ${stat(t.drivers_online, 'Online')}
    </div>

    <h3 class="mb mt">Cadastros</h3>
    <div class="stat-grid">
      ${stat(t.passengers, 'Passageiros')}
      ${stat(t.drivers, 'Mototaxistas')}
      ${stat(t.drivers_approved, 'Aprovados')}
      ${stat(t.drivers_pending, 'Aguardando aprovação',
    t.drivers_pending ? 'style="color:var(--red)"' : '')}
      ${stat(t.drivers_rejected, 'Reprovados / correção')}
    </div>

    <h3 class="mb mt">Financeiro acumulado</h3>
    <div class="fin-grid">
      <div class="fin-card in"><div class="fv">${fmt.money(t.gross_cents)}</div><div class="fl">Faturamento bruto</div></div>
      <div class="fin-card in"><div class="fv">${fmt.money(t.commission_cents)}</div><div class="fl">Comissão da plataforma</div></div>
      <div class="fin-card out"><div class="fv">${fmt.money(t.drivers_cents)}</div><div class="fl">Valores dos mototaxistas</div></div>
      <div class="fin-card warn"><div class="fv">${fmt.money(t.payout_pending_cents)}</div><div class="fl">A repassar agora</div></div>
      ${t.issues_open ? `<div class="fin-card bad"><div class="fv">${t.issues_open}</div><div class="fl">Ocorrências abertas</div></div>` : ''}
      ${t.rides_disputed ? `<div class="fin-card bad"><div class="fv">${t.rides_disputed}</div><div class="fl">Corridas em disputa</div></div>` : ''}
    </div>

    <div class="card mt"><h3>Corridas por dia (14 dias)</h3><div class="bars">${bars('rides', maxRides, false)}</div></div>
    <div class="card"><h3>Faturamento por dia</h3><div class="bars">${bars('gross', maxGross, true)}</div></div>`;
}

/* ============ mototaxistas ============ */
const DRV_STATUS_PT = { pending: 'Pendente', approved: 'Aprovado', rejected: 'Reprovado', correction: 'Correção' };
const DRV_PILL = { pending: 'yellow', approved: 'green', rejected: 'red', correction: 'blue' };

async function secDrivers(filter = '') {
  const { drivers } = await api(`/api/admin/drivers${filter ? `?status=${filter}` : ''}`);
  main().innerHTML = `
    <h2 class="mb">🏍️ Mototaxistas</h2>
    <div class="seg mb" id="drv-filter" style="max-width:560px;overflow-x:auto">
      ${['', 'pending', 'approved', 'correction', 'rejected'].map(s =>
    `<button data-f="${s}" class="${s === filter ? 'active' : ''}">${s ? DRV_STATUS_PT[s] : 'Todos'}</button>`).join('')}
    </div>
    <div class="card">
      <table class="tbl"><thead><tr>
        <th>Nome</th><th>Moto</th><th>Status</th><th>Avaliação</th><th>Online</th><th></th>
      </tr></thead><tbody>
      ${drivers.map(d => `<tr>
        <td data-l="Nome"><span><b>${escapeHtml(d.name)}</b><br>
          <span class="muted small">${escapeHtml(d.email)}</span></span></td>
        <td data-l="Moto"><span>${escapeHtml([d.moto_brand, d.moto_model].filter(Boolean).join(' '))}<br>
          <span class="plate">${escapeHtml(d.moto_plate || '—')}</span></span></td>
        <td data-l="Status"><span><span class="pill ${DRV_PILL[d.status]}">${DRV_STATUS_PT[d.status]}</span>
          ${d.blocked ? ' <span class="pill red">bloqueado</span>' : ''}</span></td>
        <td data-l="Avaliação">${d.rating ? `★ ${d.rating}` : '—'} <span class="muted small">(${d.rides_count})</span></td>
        <td data-l="Online">${d.online ? '🟢 sim' : '⚪ não'}</td>
        <td><button class="btn btn-outline btn-sm" data-open="${d.user_id}">Analisar</button></td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhum cadastro.</td></tr>'}
      </tbody></table>
    </div>`;
  $$('#drv-filter button').forEach(b => b.onclick = () => secDrivers(b.dataset.f));
  $$('[data-open]').forEach(b => b.onclick = () => openDriver(b.dataset.open));
}

async function openDriver(idd) {
  const { driver: d, documents, rides, ratings } = await api(`/api/admin/drivers/${idd}`);
  const DOC_PT = { cnh: 'CNH', crlv: 'CRLV', selfie: 'Selfie com CNH' };
  const m = openModal(`
    <h3>${escapeHtml(d.name)} <span class="pill ${DRV_PILL[d.status]}">${DRV_STATUS_PT[d.status]}</span></h3>
    <p class="muted small">
      CPF: ${escapeHtml(d.cpf || '—')} · Nasc.: ${escapeHtml(d.birth_date || '—')} · Tel.: ${escapeHtml(d.phone || '—')}<br>
      Endereço: ${escapeHtml(d.address || '—')}<br>
      Moto: <b>${escapeHtml([d.moto_brand, d.moto_model, d.moto_year].filter(Boolean).join(' '))}</b>,
      ${escapeHtml(d.moto_color || '')} · <span class="plate">${escapeHtml(d.moto_plate || '—')}</span><br>
      Enviado: ${d.submitted_at ? fmt.dt(d.submitted_at) : '—'} · Prazo: ${d.deadline_at ? fmt.dt(d.deadline_at) : '—'}
    </p>
    ${driverChecklist(d)}
    <p class="muted small">
      ${d.review_reason ? `<br>Último parecer: ${escapeHtml(d.review_reason)}` : ''}
    </p>
    <h3 class="mt">Documentos <span class="muted small">(links expiram em 10 min)</span></h3>
    <div class="grid2">
      ${documents.map(doc => `
        <a class="doc-thumb" href="${doc.url}" target="_blank" rel="noopener">
          ${doc.mime.startsWith('image/') ? `<img src="${doc.url}" alt="${DOC_PT[doc.kind]}">` : `<div class="empty">📄 PDF</div>`}
          <div class="small center" style="padding:6px">${DOC_PT[doc.kind] || doc.kind} · ${fmt.dt(doc.uploaded_at)}</div>
        </a>`).join('') || '<p class="muted small">Sem documentos.</p>'}
    </div>
    ${d.status !== 'approved' ? `
      <div class="field mt"><label>Motivo (obrigatório para reprovar/corrigir)</label>
      <input class="input" id="rev-reason" placeholder="Ex.: CNH ilegível, reenvie a foto"></div>
      <div class="row" style="flex-wrap:wrap">
        <button class="btn btn-green btn-sm" data-act="approve">Aprovar ✓</button>
        <button class="btn btn-outline btn-sm" data-act="correction">Pedir correção</button>
        <button class="btn btn-danger btn-sm" data-act="reject">Reprovar</button>
      </div>` : `
      <div class="row mt">
        <button class="btn ${d.blocked ? 'btn-green' : 'btn-danger'} btn-sm" data-block="${d.blocked ? 0 : 1}">
          ${d.blocked ? 'Desbloquear conta' : 'Bloquear conta'}</button>
      </div>`}
    <div class="row mt"><button class="btn btn-outline btn-sm" data-reset="${idd}">🔑 Link de nova senha</button></div>
    <h3 class="mt">Últimas corridas</h3>
    ${rides.map(r => `<div class="list-item"><div class="li-main">
      <div class="li-title">${escapeHtml(r.origin_text)} → ${escapeHtml(r.dest_text)}</div>
      <div class="li-sub">${fmt.dt(r.requested_at)} · ${fmt.money(r.price_cents)} · ${STATUS_PT[r.status] || r.status}</div>
    </div></div>`).join('') || '<p class="muted small">Nenhuma corrida.</p>'}
    <h3 class="mt">Avaliações</h3>
    ${ratings.map(r => `<div class="list-item"><div class="li-main">
      <div class="li-title">★ ${r.stars}</div><div class="li-sub">${escapeHtml(r.comment || 'Sem comentário')} · ${fmt.date(r.created_at)}</div>
    </div></div>`).join('') || '<p class="muted small">Nenhuma avaliação.</p>'}
  `);

  $$('[data-act]', m).forEach(b => b.onclick = async () => {
    const action = b.dataset.act;
    const reason = $('#rev-reason', m)?.value?.trim() || '';
    if (action !== 'approve' && !reason) { toast('Informe o motivo para o candidato.', 'err'); return; }
    const label = action === 'approve' ? 'Aprovar' : action === 'reject' ? 'Reprovar' : 'Pedir correção de';
    if (!await confirmModal(`${label} ${d.name}?`,
      action === 'approve' ? 'O parceiro poderá ficar online e receber corridas imediatamente.' : `Motivo: ${reason}`,
      'Confirmar', action === 'reject')) return;
    await withLoading(b, async () => {
      await api(`/api/admin/drivers/${idd}/review`, { method: 'POST', body: { action, reason } });
      m.close(); secDrivers();
    }, { okMsg: 'Decisão registrada e parceiro notificado.' }).catch(() => { });
  });

  const rb = $('[data-reset]', m);
  if (rb) rb.onclick = () => resetLink(rb, idd);
  const bb = $('[data-block]', m);
  if (bb) bb.onclick = async () => {
    const block = bb.dataset.block === '1';
    const reason = block ? await askText('Bloquear conta', 'Motivo do bloqueio') : '';
    if (block && !reason) return;
    await withLoading(bb, async () => {
      await api(`/api/admin/users/${idd}/block`, { method: 'POST', body: { blocked: block, reason } });
      m.close(); secDrivers();
    }, { okMsg: block ? 'Conta bloqueada.' : 'Conta desbloqueada.' }).catch(() => { });
  };
}

/**
 * Link de nova senha: uso único, vale 60 min. Mostrado uma vez para a
 * central enviar pelo WhatsApp do titular, depois de conferir a identidade.
 */
async function resetLink(btn, userId) {
  const ok = await confirmModal('Gerar link de nova senha?',
    'Confira antes que é mesmo o titular da conta pedindo (por exemplo, ligando para o telefone cadastrado). '
    + 'O link vale por 60 minutos e só pode ser usado uma vez.', 'Gerar link');
  if (!ok) return;
  await withLoading(btn, async () => {
    const r = await api(`/api/admin/users/${userId}/reset-link`, { method: 'POST' });
    const phone = String(r.phone || '').replace(/\D/g, '');
    const wa = phone ? `https://wa.me/55${phone.replace(/^55/, '')}?text=${encodeURIComponent(
      `Olá, ${r.name.split(' ')[0]}! Para criar uma nova senha na VAIRO, abra este link (vale por 60 minutos): ${r.url}`)}` : '';
    const m = openModal(`
      <h3>Link de nova senha</h3>
      <p class="muted small mb">Para ${escapeHtml(r.name)} · vale até ${fmt.time(r.expires_at)} · uso único.
        Ele não aparece de novo depois de fechar esta janela.</p>
      <div class="pix-code" style="word-break:break-all">${escapeHtml(r.url)}</div>
      <button class="btn btn-outline btn-sm mt" data-copy>📋 Copiar link</button>
      ${wa ? `<a class="btn btn-green btn-sm mt" href="${wa}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>` : ''}`);
    m.querySelector('[data-copy]').onclick = async () => {
      try { await navigator.clipboard.writeText(r.url); toast('Link copiado.', 'ok'); }
      catch { toast('Copie o link manualmente.', 'err'); }
    };
  }).catch(() => { });
}

/** Conferência dos requisitos do condutor (o que ele informou x o que a foto da CNH mostra). */
function driverChecklist(d) {
  const years = iso => {
    if (!iso) return null;
    const b = new Date(iso + 'T00:00:00'), t = new Date();
    let y = t.getFullYear() - b.getFullYear();
    if (t < new Date(t.getFullYear(), b.getMonth(), b.getDate())) y--;
    return y;
  };
  const age = years(d.birth_date), cnhYears = years(d.cnh_first_date);
  const expired = d.cnh_expiry && new Date(d.cnh_expiry + 'T23:59:59') < new Date();
  const item = (ok, text) => `<li>${ok === null ? '❔' : ok ? '✅' : '❌'} ${text}</li>`;
  return `<div class="card" style="margin:10px 0">
    <b>Requisitos informados</b> <span class="muted small">— confira com a foto da CNH antes de aprovar</span>
    <ul class="small" style="list-style:none;padding:0;margin:8px 0 0;line-height:1.8">
      ${item(age === null ? null : age >= 21, `Idade: ${age ?? 'não informada'}${age !== null ? ' anos' : ''}`)}
      ${item(d.cnh_expiry ? !expired : null, `CNH válida até ${d.cnh_expiry ? escapeHtml(d.cnh_expiry.split('-').reverse().join('/')) : 'não informado'}`)}
      ${cnhYears === null
        ? item(null, 'Tempo de habilitação: confira a data da 1ª habilitação na foto da CNH (mínimo de 2 anos)')
        : item(cnhYears >= 2, `Habilitado há ${cnhYears} anos (informado no cadastro)`)}
      ${item(d.decl_cat_a_ear == null ? null : !!d.decl_cat_a_ear, 'Declarou categoria A com EAR')}
      ${item(d.decl_course == null ? null : !!d.decl_course, 'Declarou ter o curso de mototaxista')}
    </ul></div>`;
}

/* ============ importação de planilha de locais ============ */

/** Lê CSV (; ou ,, com aspas) e devolve linhas como objetos pelo cabeçalho. */
function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(x => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some(x => x.trim())) rows.push(row);
  const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_');
  const head = (rows.shift() || []).map(norm);
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Converte uma linha da planilha no formato do servidor. */
function csvRowToPlace(o) {
  const pick = (...k) => { for (const x of k) if (o[x]) return o[x]; return ''; };
  const num = v => Number(String(v).replace(',', '.'));
  const street = pick('logradouro', 'endereco', 'rua');
  const number = pick('numero', 'n', 'num');
  const district = pick('bairro');
  const detail = pick('detail', 'detalhe') || [street && number ? `${street}, ${number}` : street, district]
    .filter(Boolean).join(' – ');
  return {
    name: pick('nome', 'name', 'nome_do_local'),
    tags: [pick('categoria', 'tipo_de_estabelecimento'), pick('palavras_chave', 'tags')].filter(Boolean).join(' ') || null,
    detail: detail || null,
    lat: num(pick('latitude', 'lat')), lng: num(pick('longitude', 'lng', 'lon')),
  };
}

async function importPlacesFile(file) {
  const box = $('#imp-preview');
  if (!file) return;
  let rows;
  try { rows = parseCsv(await file.text()).map(csvRowToPlace); }
  catch { box.innerHTML = '<p class="err-text">Não consegui ler o arquivo. Salve a planilha como CSV.</p>'; return; }
  if (!rows.length) { box.innerHTML = '<p class="err-text">A planilha está vazia.</p>'; return; }
  box.innerHTML = '<div class="spinner"></div>';
  const ST = {
    novo: ['green', 'novo'], ja_existe: ['gray', 'já existe'], possivel_duplicata: ['yellow', 'possível duplicata'],
    repetido_na_planilha: ['yellow', 'repetido na planilha'], fora_da_area: ['red', 'fora da área'], invalido: ['red', 'inválido'],
  };
  const render = (r, done) => {
    const s = r.summary;
    box.innerHTML = `
      <p><b>${done ? 'Importação concluída' : 'Prévia (nada foi gravado ainda)'}</b> — ${s.total} linha(s):
        <span class="pill green">${s.novos} ${done ? 'cadastrado(s)' : 'novo(s)'}</span>
        <span class="pill gray">${s.ja_existem} já existem</span>
        <span class="pill yellow">${s.possiveis_duplicatas + s.repetidos_na_planilha} possíveis duplicatas</span>
        <span class="pill red">${s.fora_da_area + s.invalidos} fora da área / inválidos</span></p>
      <div style="max-height:320px;overflow:auto">
        <table class="tbl"><thead><tr><th>Linha</th><th>Nome</th><th>Situação</th><th>Detalhe</th></tr></thead><tbody>
        ${r.results.map(x => `<tr><td>${x.line}</td><td>${escapeHtml(x.name)}</td>
          <td><span class="pill ${ST[x.status][0]}">${ST[x.status][1]}</span></td><td class="small">${escapeHtml(x.message)}</td></tr>`).join('')}
        </tbody></table></div>
      ${!done && s.novos ? `<button class="btn btn-primary mt" id="imp-go">Cadastrar os ${s.novos} novo(s)</button>` : ''}
      ${done ? '<button class="btn btn-outline btn-sm mt" id="imp-refresh">Atualizar a lista</button>' : ''}`;
    const go = $('#imp-go');
    if (go) go.onclick = () => withLoading(go, async () => {
      const r2 = await api('/api/admin/places/import', { method: 'POST', body: { rows, dry_run: false, source: file.name } });
      render(r2, true);
    }, { okMsg: 'Locais cadastrados. Já aparecem na busca dos passageiros.' }).catch(() => { });
    const rf = $('#imp-refresh');
    if (rf) rf.onclick = () => secMaps();
  };
  try {
    render(await api('/api/admin/places/import', { method: 'POST', body: { rows, dry_run: true } }), false);
  } catch (e) { box.innerHTML = `<p class="err-text">${escapeHtml(e.message)}</p>`; }
}

/* ============ privacidade (LGPD) ============ */
async function secPrivacy() {
  const [{ requests }, { backups }] = await Promise.all([
    api('/api/admin/deletion-requests'), api('/api/admin/backups')]);
  const ST = { pendente: 'yellow', concluido: 'green', cancelado: 'gray' };
  main().innerHTML = `
    <h2 class="mb">🔒 Privacidade (LGPD)</h2>
    <div class="card">
      <h3>Pedidos de exclusão de conta</h3>
      <p class="muted small mb">A anonimização apaga nome, e-mail, telefone, CPF, foto, documentos, mensagens,
        GPS e endereços. Corridas, pagamentos e livro-caixa ficam guardados sem identificar a pessoa.
        Antes, confira se não há valores a pagar ou receber. <b>Não pode ser desfeita.</b></p>
      ${requests.length ? requests.map(r => `
        <div class="list-item"><div class="li-main">
          <div class="li-title">${escapeHtml(r.user_name)} · ${r.user_role === 'driver' ? 'motorista' : 'passageiro'}
            <span class="pill ${ST[r.status]}">${r.status}</span>
            ${r.active_ride ? '<span class="pill red">corrida em andamento</span>' : ''}</div>
          <div class="li-sub">Pedido em ${fmt.dt(r.created_at)} · ${escapeHtml(r.user_email)} · ${escapeHtml(r.user_phone || '')}
            ${r.reason ? `<br>Motivo: ${escapeHtml(r.reason)}` : ''}</div></div>
          ${r.status === 'pendente' ? `<button class="btn btn-danger btn-sm" data-anon="${r.user_id}" ${r.active_ride ? 'disabled' : ''}>Anonimizar</button>` : ''}
        </div>`).join('') : '<div class="empty"><div class="eico">✅</div>Nenhum pedido de exclusão.</div>'}
    </div>
    <div class="card">
      <h3>💾 Cópias do banco</h3>
      <p class="muted small mb">Uma cópia por dia, no mesmo disco do servidor. <b>Baixe uma regularmente e guarde em
        outro lugar seguro</b> (ela contém dados pessoais): se o disco do servidor se perder, as cópias daqui vão junto.
        Cada download fica na auditoria.</p>
      ${backups.length ? backups.map(b => `<div class="list-item"><div class="li-main">
          <div class="li-title">${fmt.dt(b.at)}</div><div class="li-sub">${(b.size / 1048576).toFixed(1)} MB</div></div>
          <a class="btn btn-outline btn-sm" href="/api/admin/backups/${encodeURIComponent(b.name)}" download>Baixar</a></div>`).join('')
        : '<p class="muted small">Nenhuma cópia ainda (a primeira é feita 1 minuto depois de o servidor ligar).</p>'}
      <button class="btn btn-navy btn-sm mt" id="bk-now">Fazer uma cópia agora</button>
    </div>`;
  $('#bk-now').onclick = () => withLoading($('#bk-now'), async () => {
    await api('/api/admin/backups', { method: 'POST' });
    secPrivacy();
  }, { okMsg: 'Cópia feita.' }).catch(() => { });
  $$('[data-anon]').forEach(b => b.onclick = async () => {
    const word = await askText('Anonimizar conta (LGPD)', 'Esta ação NÃO pode ser desfeita. Digite ANONIMIZAR para confirmar');
    if (!word) return;
    if (word.trim() !== 'ANONIMIZAR') { toast('Confirmação incorreta. Nada foi alterado.', 'err'); return; }
    await withLoading(b, async () => {
      await api(`/api/admin/users/${b.dataset.anon}/anonymize`, { method: 'POST', body: { confirm: 'ANONIMIZAR' } });
      secPrivacy();
    }, { okMsg: 'Conta anonimizada e registrada na auditoria.' }).catch(() => { });
  });
}

/** Caixa de texto em modal (substitui `prompt`, que é bloqueado em vários celulares). */
function askText(title, label, { value = '', multiline = false, type = 'text' } = {}) {
  return new Promise(resolve => {
    const m = openModal(`
      <h3>${escapeHtml(title)}</h3>
      <div class="field"><label>${escapeHtml(label)}</label>
        ${multiline
        ? `<textarea class="input" id="ask-v" maxlength="500">${escapeHtml(value)}</textarea>`
        : `<input class="input" id="ask-v" type="${type}" value="${escapeHtml(value)}">`}</div>
      <button class="btn btn-primary" data-ok>Confirmar</button>
      <button class="btn btn-outline mt" data-no>Cancelar</button>`,
      { onClose: () => resolve(null) });
    setTimeout(() => $('#ask-v', m)?.focus(), 80);
    $('[data-ok]', m).onclick = () => { const v = $('#ask-v', m).value.trim(); resolve(v); m.close(); };
    $('[data-no]', m).onclick = () => { resolve(null); m.close(); };
  });
}

/* ============ passageiros ============ */
/** Mensagem de pesquisa para quem se cadastrou e ainda não pediu corrida (o nome entra sozinho). */
const WA_PASSENGER_TEXT = nome => `Oi, ${nome}! Aqui é da VAIRO, o mototáxi de Assis Chateaubriand 🏍️
Vi que você se cadastrou no app, obrigado! 🙏
Posso te perguntar uma coisa rápida? Você chegou a tentar pedir uma corrida? Se não, o que te impediu: não achou mototaxista, não entendeu alguma tela, ou outro motivo?
Sua resposta me ajuda a melhorar o app pra você. 😊`;
/** Link do WhatsApp com a mensagem pronta; só abre a conversa — quem envia é você. */
function waLink(phone, text) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  if (!d.startsWith('55')) d = '55' + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
}
/** Android: abre direto o app WhatsApp Business (com.whatsapp.w4b), e não o pessoal. */
function waBusinessLink(phone, text) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  if (!d.startsWith('55')) d = '55' + d;
  return `intent://send/?phone=${d}&text=${encodeURIComponent(text)}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;end`;
}
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const firstName = n => { const f = String(n || '').trim().split(/\s+/)[0] || ''; return f ? f[0].toUpperCase() + f.slice(1).toLowerCase() : 'tudo bem'; };

async function secPassengers() {
  const { passengers } = await api('/api/admin/passengers');
  main().innerHTML = `
    <h2 class="mb">👥 Passageiros</h2>
    <p class="muted small mb">💬 <b>WhatsApp</b> abre a conversa com a mensagem pronta e o nome do passageiro. No celular Android, <b>Business</b> abre direto o WhatsApp Business; <b>Copiar</b> serve para qualquer WhatsApp. Quem envia é você; mande uma por vez e respeite quem pedir para parar.</p>
    <div class="card">
      <table class="tbl"><thead><tr>
        <th>Nome</th><th>Contato</th><th>Corridas</th><th>Cancel.</th><th>Desde</th><th></th>
      </tr></thead><tbody>
      ${passengers.map(p => `<tr>
        <td data-l="Nome"><span><b>${escapeHtml(p.name)}</b>${p.blocked ? ' <span class="pill red">bloqueado</span>' : ''}</span></td>
        <td data-l="Contato"><span class="small">${escapeHtml(p.email)}<br>${escapeHtml(p.phone || '')}</span></td>
        <td data-l="Corridas">${p.rides_count}</td>
        <td data-l="Cancelamentos">${p.cancels_count}</td>
        <td data-l="Desde" class="small">${fmt.date(p.created_at)}</td>
        <td><div class="row" style="flex-wrap:wrap;gap:8px;justify-content:flex-end"><button class="btn ${p.blocked ? 'btn-green' : 'btn-danger'} btn-sm" data-block="${p.id}" data-to="${p.blocked ? 0 : 1}">
          ${p.blocked ? 'Desbloquear' : 'Bloquear'}</button>
          <button class="btn btn-outline btn-sm" data-reset="${p.id}">🔑 Nova senha</button>
          ${!p.blocked && !p.rides_count && waLink(p.phone, '.') ? `<a class="btn btn-green btn-sm" target="_blank" rel="noopener"
            href="${waLink(p.phone, WA_PASSENGER_TEXT(firstName(p.name)))}" title="Abre o WhatsApp com a mensagem pronta">💬 WhatsApp</a>
          ${IS_ANDROID ? `<a class="btn btn-outline btn-sm" href="${waBusinessLink(p.phone, WA_PASSENGER_TEXT(firstName(p.name)))}"
            title="Abre direto o WhatsApp Business da VAIRO">💼 Business</a>` : ''}
          <button class="btn btn-outline btn-sm" data-copy-wa="${escapeHtml(WA_PASSENGER_TEXT(firstName(p.name)))}"
            title="Copia a mensagem para colar em qualquer WhatsApp">📋 Copiar</button>` : ''}</div></td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhum passageiro.</td></tr>'}
      </tbody></table>
    </div>`;
  $$('[data-reset]').forEach(b => b.onclick = () => resetLink(b, b.dataset.reset));
  $$('[data-copy-wa]').forEach(b => b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copyWa); toast('Mensagem copiada! Cole no WhatsApp.', 'ok'); }
    catch { toast('Não foi possível copiar neste navegador.', 'err'); }
  });
  $$('[data-block]').forEach(b => b.onclick = async () => {
    const block = b.dataset.to === '1';
    const reason = block ? await askText('Bloquear passageiro', 'Motivo do bloqueio') : '';
    if (block && !reason) return;
    await withLoading(b, async () => {
      await api(`/api/admin/users/${b.dataset.block}/block`, { method: 'POST', body: { blocked: block, reason } });
      secPassengers();
    }, { okMsg: 'Atualizado.' }).catch(() => { });
  });
}

/* ============ corridas ============ */
async function secRides(filter = '') {
  const { rides } = await api(`/api/admin/rides${filter ? `?status=${filter}` : ''}`);
  const FILTERS = ['', 'pending_payment', 'requested', 'accepted', 'in_progress',
    'awaiting_confirmation', 'completed', 'cancelled', 'disputed'];
  main().innerHTML = `
    <h2 class="mb">🛣️ Corridas</h2>
    <div class="seg mb" style="overflow-x:auto" id="ride-filter">
      ${FILTERS.map(s => `<button data-f="${s}" class="${s === filter ? 'active' : ''}"
        style="white-space:nowrap">${s ? (STATUS_PT[s] || s) : 'Todas'}</button>`).join('')}
    </div>
    <div class="card">
      <table class="tbl"><thead><tr>
        <th>Quando</th><th>Trajeto</th><th>Passageiro</th><th>Mototaxista</th>
        <th>Valor</th><th>Comissão</th><th>Pagamento</th><th>Status</th><th></th>
      </tr></thead><tbody>
      ${rides.map(r => `<tr>
        <td data-l="Quando" class="small">${fmt.dt(r.requested_at)}</td>
        <td data-l="Trajeto"><span class="small">${escapeHtml(r.origin_text)}<br>→ ${escapeHtml(r.dest_text)}<br>
          <span class="muted">${fmt.dist(r.distance_m)} · ${r.category}</span></span></td>
        <td data-l="Passageiro" class="small">${escapeHtml(r.passenger_name)}</td>
        <td data-l="Mototaxista" class="small">${escapeHtml(r.driver_name || '—')}</td>
        <td data-l="Valor"><b>${fmt.money(r.price_cents)}</b>${r.night_cents ? `<br><span class="small" style="color:#b9b2ff">🌙 +${r.night_pct}% (${fmt.money(r.night_cents)})</span>` : ''}</td>
        <td data-l="Comissão" class="small">${r.commission_cents != null ? fmt.money(r.commission_cents) : '—'}</td>
        <td data-l="Pagamento" class="small">${PAY_PT[r.payment_method]}<br>
          <span class="muted">${PAYMENT_STATUS_PT[r.payment_status] || r.payment_status}</span></td>
        <td data-l="Status"><span class="pill ${STATUS_PILL[r.status] || 'gray'}">${STATUS_PT[r.status] || r.status}</span></td>
        <td><button class="btn btn-outline btn-sm" data-ride="${r.id}">Detalhes</button></td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhuma corrida.</td></tr>'}
      </tbody></table>
    </div>`;
  $$('#ride-filter button').forEach(b => b.onclick = () => secRides(b.dataset.f));
  $$('[data-ride]').forEach(b => b.onclick = () => openRide(b.dataset.ride));
}

async function openRide(idd) {
  const { ride: r, events, payment, locations } = await api(`/api/admin/rides/${idd}`);
  const m = openModal(`
    <h3>Corrida ${r.id.slice(-6)} <span class="pill ${STATUS_PILL[r.status] || 'gray'}">${STATUS_PT[r.status] || r.status}</span></h3>
    <p class="muted small">
      ${escapeHtml(r.origin_text)} → ${escapeHtml(r.dest_text)}<br>
      Passageiro: <b>${escapeHtml(r.passenger_name)}</b> · Mototaxista: <b>${escapeHtml(r.driver_name || '—')}</b><br>
      ${fmt.dist(r.distance_m)} · ${r.category}<br>
      Valor: <b>${fmt.money(r.price_cents)}</b>${r.night_cents ? ` (valor normal ${fmt.money(r.base_price_cents)} + 🌙 adicional noturno de ${r.night_pct}%: ${fmt.money(r.night_cents)})` : ''} · Comissão (${r.commission_pct}%):
      ${r.commission_cents != null ? fmt.money(r.commission_cents) : '—'} ·
      Parceiro: ${r.driver_cents != null ? fmt.money(r.driver_cents) : '—'}<br>
      ${r.confirmed_by ? `Conclusão confirmada por: <b>${escapeHtml(r.confirmed_by)}</b><br>` : ''}
      ${r.cancel_reason ? `Cancelamento (${r.cancelled_by}): ${escapeHtml(r.cancel_reason)} — estado anterior: ${r.cancel_prev_status}<br>` : ''}
      Últimas posições registradas: ${locations?.length || 0}
    </p>

    <h3 class="mt">Pagamento</h3>
    ${payment ? `
      <div class="list-item"><div class="li-main">
        <div class="li-title">${PAY_PT[payment.method]} · ${fmt.money(payment.amount_cents)}
          ${payment.test_mode ? '<span class="pill yellow">teste</span>' : ''}</div>
        <div class="li-sub">Provedor: ${escapeHtml(payment.provider)}
          ${payment.provider_payment_id ? `· id ${escapeHtml(payment.provider_payment_id)}` : ''}<br>
          ${payment.paid_at ? `Pago em ${fmt.dt(payment.paid_at)}` : 'Sem data de pagamento'}
          ${payment.provider_fee_cents ? ` · taxa do provedor ${fmt.money(payment.provider_fee_cents)}` : ''}</div>
      </div><span class="pill ${payment.status === 'pago' || payment.status === 'dinheiro_recebido' ? 'green'
      : payment.status === 'estornado' || payment.status === 'recusado' ? 'red' : 'yellow'}">
        ${PAYMENT_STATUS_PT[payment.status] || payment.status}</span></div>
      <div class="row mt" style="flex-wrap:wrap">
        <button class="btn btn-outline btn-sm" data-sync>Sincronizar com o provedor</button>
        ${['pago', 'autorizado', 'aguardando_pagamento'].includes(payment.status)
      ? '<button class="btn btn-danger btn-sm" data-refund>Estornar</button>' : ''}
      </div>` : '<p class="muted small">Sem cobrança registrada.</p>'}

    ${r.status === 'accepted' ? `<div class="card mt">
      <b>Embarque</b> <span class="muted small">${r.arrived_at ? `mototaxista chegou às ${fmt.time(r.arrived_at)}` : 'mototaxista ainda a caminho'}</span>
      <p class="muted small">Use só se o passageiro não conseguir mostrar o código (sem bateria, sem internet),
        depois de falar com ele. Fica registrado quem confirmou e o motivo.</p>
      <button class="btn btn-outline btn-sm" data-board ${r.arrived_at ? '' : 'disabled'}>Confirmar embarque pela central</button>
    </div>` : ''}

    <h3 class="mt">Linha do tempo</h3>
    <div class="timeline">
      ${events.map(e => `<div class="tev"><b>${escapeHtml(e.type)}</b>
        <div class="muted small">${fmt.dt(e.at)}${e.details ? ` · ${escapeHtml(e.details)}` : ''}</div></div>`).join('')}
    </div>`);

  const sync = $('[data-sync]', m);
  if (sync) sync.onclick = () => withLoading(sync, async () => {
    const r2 = await api(`/api/admin/rides/${idd}/sync-payment`, { method: 'POST' });
    toast(`Status no provedor: ${r2.status}`, 'ok');
    m.close(); openRide(idd);
  });
  const board = $('[data-board]', m);
  if (board) board.onclick = async () => {
    const reason = await askText('Confirmar embarque pela central', 'Motivo (ex.: passageiro sem bateria, confirmado por ligação)');
    if (!reason) return;
    await withLoading(board, async () => {
      await api(`/api/admin/rides/${idd}/confirm-boarding`, { method: 'POST', body: { reason } });
      m.close(); openRide(idd);
    }, { okMsg: 'Embarque confirmado e registrado na auditoria.' }).catch(() => { });
  };
  const ref = $('[data-refund]', m);
  if (ref) ref.onclick = async () => {
    const reason = await askText('Estornar pagamento', 'Motivo do estorno (fica na auditoria)');
    if (!reason) return;
    await withLoading(ref, async () => {
      await api(`/api/admin/rides/${idd}/refund`, { method: 'POST', body: { reason } });
      m.close(); secRides();
    }, { okMsg: 'Estorno solicitado ao provedor.' }).catch(() => { });
  };
}

/* ============ financeiro ============ */
async function secFinance() {
  const f = await api('/api/admin/finance');
  const t = f.totals;
  main().innerHTML = `
    ${testBanner(f.test_mode)}
    <h2 class="mb">💰 Financeiro</h2>
    <p class="muted small mb">Provedor: <b>${escapeHtml(f.provider)}</b> ·
      todos os valores vêm do livro-caixa (somente inserção, nunca editado).</p>
    <div class="card" id="wd-card"><div class="spinner"></div></div>

    <div class="fin-grid mb">
      <div class="fin-card in"><div class="fv">${fmt.money(t.cobrado)}</div><div class="fl">Total cobrado</div></div>
      <div class="fin-card in"><div class="fv">${fmt.money(t.comissao)}</div><div class="fl">Comissão da plataforma</div></div>
      <div class="fin-card out"><div class="fv">${fmt.money(t.repasse_devido)}</div><div class="fl">Repasses devidos</div></div>
      <div class="fin-card out"><div class="fv">${fmt.money(t.repasse_pago)}</div><div class="fl">Repasses pagos</div></div>
      <div class="fin-card warn"><div class="fv">${fmt.money(f.saldos.reduce((s, x) => s + Math.max(0, x.pending_cents), 0))}</div><div class="fl">A repassar (saldo das carteiras)</div></div>
      <div class="fin-card warn"><div class="fv">${fmt.money(t.divida_motoboys)}</div><div class="fl">Comissão a receber (dinheiro)</div></div>
      <div class="fin-card bad"><div class="fv">${fmt.money(t.estornos)}</div><div class="fl">Estornos</div></div>
      <div class="fin-card"><div class="fv">${fmt.money(t.taxas_provedor)}</div><div class="fl">Taxas do provedor</div></div>
    </div>

    <div class="card">
      <h3>Pagamentos por situação</h3>
      <table class="tbl"><thead><tr><th>Situação</th><th>Qtd.</th><th>Total</th></tr></thead><tbody>
        ${f.porStatusPagamento.map(s => `<tr>
          <td data-l="Situação">${PAYMENT_STATUS_PT[s.status] || s.status}</td>
          <td data-l="Qtd.">${s.qtd}</td>
          <td data-l="Total">${fmt.money(s.total)}</td></tr>`).join('') ||
    '<tr><td class="muted">Nenhum pagamento.</td></tr>'}
      </tbody></table>
    </div>

    <div class="card">
      <h3>Saldos dos mototaxistas</h3>
      <table class="tbl"><thead><tr>
        <th>Mototaxista</th><th>Ganhou</th><th>Já recebeu</th><th>A receber</th><th>Deve (comissão)</th><th></th>
      </tr></thead><tbody>
      ${f.saldos.map(s => `<tr>
        <td data-l="Mototaxista"><b>${escapeHtml(s.name)}</b></td>
        <td data-l="Ganhou">${fmt.money(s.earned_cents)}</td>
        <td data-l="Já recebeu">${fmt.money(s.paid_cents)}</td>
        <td data-l="A receber"><b style="color:var(--green)">${fmt.money(s.pending_cents)}</b></td>
        <td data-l="Deve"><b style="color:${s.debt_cents ? 'var(--red)' : 'inherit'}">${fmt.money(s.debt_cents)}</b></td>
        <td><span style="display:flex;gap:6px;flex-wrap:wrap">
          ${s.pending_cents > 0 ? `<button class="btn btn-green btn-sm" data-pay="${s.driver_id}" data-max="${s.pending_cents}" data-name="${escapeHtml(s.name)}">Repassar</button>` : ''}
          ${s.debt_cents > 0 ? `<button class="btn btn-outline btn-sm" data-settle="${s.driver_id}" data-max="${s.debt_cents}">Quitar</button>` : ''}
        </span></td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhum saldo em aberto.</td></tr>'}
      </tbody></table>
    </div>

    <div class="card">
      <h3>Histórico de transações</h3>
      <table class="tbl"><thead><tr><th>Data</th><th>Tipo</th><th>Mototaxista</th><th>Valor</th><th>Descrição</th></tr></thead><tbody>
      ${f.transacoes.slice(0, 80).map(x => `<tr>
        <td data-l="Data" class="small">${fmt.dt(x.created_at)}</td>
        <td data-l="Tipo"><span class="pill ${x.kind === 'comissao' ? 'green'
      : x.kind === 'estorno' ? 'red' : x.kind.startsWith('repasse') ? 'blue' : 'gray'}">${x.kind}</span>
          ${x.test_mode ? '<span class="pill yellow">teste</span>' : ''}</td>
        <td data-l="Mototaxista" class="small">${escapeHtml(x.driver_name || '—')}</td>
        <td data-l="Valor"><b>${fmt.money(x.amount_cents)}</b></td>
        <td data-l="Descrição" class="small">${escapeHtml(x.description || '')}</td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhuma transação.</td></tr>'}
      </tbody></table>
    </div>`;

  renderWithdrawals();

  $$('[data-pay]').forEach(b => b.onclick = async () => {
    const max = Number(b.dataset.max);
    const v = await askText(`Repassar para ${b.dataset.name}`,
      `Valor em reais (máximo ${fmt.money(max)})`, { value: (max / 100).toFixed(2) });
    if (v === null) return;
    const cents = Math.round(parseFloat(v.replace(',', '.')) * 100);
    if (!Number.isFinite(cents) || cents <= 0) { toast('Valor inválido.', 'err'); return; }
    const ref = await askText('Comprovante', 'Identificação do Pix/transferência (opcional)');
    await withLoading(b, async () => {
      await api('/api/admin/payouts', {
        method: 'POST',
        body: { driver_id: b.dataset.pay, amount_cents: cents, method: 'pix', reference: ref || null },
      });
      secFinance();
    }, { okMsg: 'Repasse registrado e parceiro notificado.' }).catch(() => { });
  });

  $$('[data-settle]').forEach(b => b.onclick = async () => {
    const max = Number(b.dataset.max);
    const v = await askText('Quitar comissão',
      `Valor recebido do mototaxista em reais (máximo ${fmt.money(max)})`,
      { value: (max / 100).toFixed(2) });
    if (v === null) return;
    const cents = Math.round(parseFloat(v.replace(',', '.')) * 100);
    await withLoading(b, async () => {
      await api(`/api/admin/drivers/${b.dataset.settle}/settle-debt`, {
        method: 'POST', body: { amount_cents: cents },
      });
      secFinance();
    }, { okMsg: 'Quitação registrada.' }).catch(() => { });
  });
}

/* ============ ocorrências ============ */
async function secIssues(filter = '') {
  const { issues } = await api(`/api/admin/issues${filter ? `?status=${filter}` : ''}`);
  main().innerHTML = `
    <h2 class="mb">⚠️ Ocorrências</h2>
    <div class="seg mb" id="iss-filter" style="max-width:520px">
      ${['', 'aberta', 'em_analise', 'resolvida', 'rejeitada'].map(s =>
    `<button data-f="${s}" class="${s === filter ? 'active' : ''}">${s || 'Todas'}</button>`).join('')}
    </div>
    <div class="card">
      ${issues.length ? issues.map(i => `
        <div class="list-item">
          <div class="li-main">
            <div class="li-title">${escapeHtml(i.kind === 'nao_embarquei' ? 'Não embarquei (contestação)' : i.kind)}
              <span class="pill ${i.status === 'aberta' ? 'red' : i.status === 'resolvida' ? 'green' : 'yellow'}">${i.status}</span>
              <span class="pill gray">${STATUS_PT[i.ride_status] || i.ride_status}</span></div>
            <div class="li-sub">
              ${escapeHtml(i.user_name)} · ${fmt.dt(i.created_at)}<br>
              ${escapeHtml(i.origin_text)} → ${escapeHtml(i.dest_text)} · ${fmt.money(i.price_cents)}
              · mototaxista: ${escapeHtml(i.driver_name || '—')}<br>
              ${i.boarding_confirmed_at ? `Embarque confirmado ${i.boarding_method === 'codigo' ? 'com o código do passageiro' : i.boarding_method === 'central' ? 'pela central' : ''}
                em ${fmt.dt(i.boarding_confirmed_at)} por ${escapeHtml(i.boarding_confirmed_by_name || '—')}
                ${i.boarding_dist_m != null ? `· mototaxista a ${i.boarding_dist_m} m do ponto de embarque` : '· sem GPS do mototaxista'}<br>` : ''}
              ${i.description ? `"${escapeHtml(i.description)}"` : '<i>sem descrição</i>'}
              ${i.resolution ? `<br><b>Resolução:</b> ${escapeHtml(i.resolution)}` : ''}
            </div>
          </div>
          ${['aberta', 'em_analise'].includes(i.status)
      ? `<button class="btn btn-navy btn-sm" data-res="${i.id}">Analisar</button>` : ''}
        </div>`).join('')
      : '<div class="empty"><div class="eico">✅</div>Nenhuma ocorrência registrada.</div>'}
    </div>`;
  $$('#iss-filter button').forEach(b => b.onclick = () => secIssues(b.dataset.f));
  $$('[data-res]').forEach(b => b.onclick = () => resolveIssue(b.dataset.res));
}

function resolveIssue(issueId) {
  const m = openModal(`
    <h3>Analisar ocorrência</h3>
    <p class="muted mb">Escolha o destino do dinheiro desta corrida. A decisão fica na auditoria.</p>
    <div class="field"><label>Parecer (vai para o passageiro e o mototaxista)</label>
      <textarea class="input" id="res-note" maxlength="500" placeholder="Ex.: GPS confirma a chegada ao destino"></textarea></div>
    <button class="btn btn-green" data-a="concluir">Concluir corrida (libera comissão e repasse)</button>
    <button class="btn btn-danger mt" data-a="estornar">Estornar ao passageiro (cancela a corrida)</button>
    <button class="btn btn-outline mt" data-a="rejeitar">Rejeitar ocorrência (sem mudança financeira)</button>`);
  $$('[data-a]', m).forEach(b => b.onclick = async () => {
    const note = $('#res-note', m).value.trim();
    if (!note) { toast('Escreva o parecer.', 'err'); return; }
    await withLoading(b, async () => {
      await api(`/api/admin/issues/${issueId}/resolve`, {
        method: 'POST', body: { action: b.dataset.a, note },
      });
      m.close(); secIssues();
    }, { okMsg: 'Ocorrência encerrada.' }).catch(() => { });
  });
}

/* ============ pagamentos (credenciais do provedor) ============ */
async function secPayments() {
  const c = await api('/api/admin/payment-config');
  const sp = await api('/api/admin/split-drivers');
  const f = (k, label, help, type = 'password') => {
    const v = c.credentials[k];
    const origem = v.source === 'banco' ? '<span class="pill green">salva aqui</span>'
      : v.source === 'ambiente' ? '<span class="pill blue">vem do .env</span>'
        : '<span class="pill gray">não configurada</span>';
    return `<div class="field">
      <label>${label} ${origem}</label>
      <input class="input" data-cred="${k}" type="${type}" autocomplete="off"
        placeholder="${v.filled ? escapeHtml(v.value || '••••••') : 'cole aqui'}"
        value="${k === 'PUBLIC_URL' ? escapeHtml(v.value || '') : ''}">
      <p class="muted small" style="margin-top:4px">${help}</p>
    </div>`;
  };

  main().innerHTML = `
    ${testBanner(c.test_mode)}
    <h2 class="mb">💳 Pagamentos</h2>

    <div class="card">
      <h3>Passo 1 · Criar o aplicativo no Mercado Pago</h3>
      <ol class="muted small" style="padding-left:18px;line-height:1.9">
        <li>Entre em <a href="https://www.mercadopago.com.br/developers/panel/app" target="_blank" rel="noopener">mercadopago.com.br/developers</a> com a conta <b>da empresa</b>.</li>
        <li>Clique em <b>Criar aplicação</b> → nome "VAIRO" → produto <b>Pagamentos online</b> → modelo <b>Marketplace</b>.</li>
        <li>Na aplicação criada, abra <b>Credenciais de produção</b> e copie o <b>Access token</b> e a <b>Public key</b>.</li>
        <li>Em <b>Webhooks</b>, cadastre a URL abaixo, marque o evento <b>Pagamentos</b> e copie a <b>Assinatura secreta</b>.</li>
      </ol>
      <div class="field mt">
        <label>URL do webhook (cadastre no Mercado Pago)</label>
        <div class="row">
          <input class="input" id="wh-url" readonly value="${escapeHtml(c.webhook_url || 'defina a URL pública abaixo')}">
          <button class="btn btn-outline btn-sm" id="wh-copy">Copiar</button>
        </div>
      </div>
      <div class="field">
        <label>URL de retorno do OAuth (cadastre em "Redirect URIs")</label>
        <div class="row">
          <input class="input" id="rd-url" readonly value="${escapeHtml(c.oauth_redirect_uri || 'defina a URL pública abaixo')}">
          <button class="btn btn-outline btn-sm" id="rd-copy">Copiar</button>
        </div>
      </div>
    </div>

    <div class="card">
      <h3>Passo 2 · Colar as credenciais</h3>
      <p class="muted small mb">Ficam cifradas no banco. Campos em branco não alteram o que já está salvo.</p>
      ${f('PUBLIC_URL', 'URL pública do sistema', 'Ex.: https://assis-mototaxi.fly.dev — usada no webhook e no OAuth.', 'text')}
      ${f('MP_ACCESS_TOKEN', 'Access token (produção)', 'Começa com APP_USR-. É o segredo mais importante: nunca compartilhe.')}
      ${f('MP_PUBLIC_KEY', 'Public key', 'Necessária para cobrar no cartão. Sem ela, só Pix.')}
      ${f('MP_WEBHOOK_SECRET', 'Assinatura secreta do webhook', 'Sem ela, eventos do provedor não são aplicados (só registrados).')}
      <h3 class="mt">Recebimento direto (split)</h3>
      ${f('MP_CLIENT_ID', 'Client ID do aplicativo', 'Permite que cada mototaxista conecte a conta dele e receba direto.')}
      ${f('MP_CLIENT_SECRET', 'Client Secret do aplicativo', 'Fica só no servidor, cifrado.')}
      <div class="field">
        <label>Quando cobrar o passageiro</label>
        <select class="input" id="charge-timing">
          <option value="antes" ${c.charge_timing === 'antes' ? 'selected' : ''}>
            Antes de chamar o mototaxista — dinheiro garantido, repasse manual
          </option>
          <option value="apos_aceite" ${c.charge_timing === 'apos_aceite' ? 'selected' : ''}>
            Depois do aceite — permite o split automático na conta do parceiro
          </option>
        </select>
        <p class="muted small" style="margin-top:4px">
          O split só funciona cobrando depois do aceite, porque o Mercado Pago precisa
          saber de quem é a conta que recebe. Nesse modo a corrida não inicia enquanto
          o pagamento não é confirmado.
        </p>
      </div>
      <button class="btn btn-primary" id="pc-save">Salvar credenciais</button>
    </div>

    <div class="card">
      <h3>Passo 3 · Testar a conexão</h3>
      <button class="btn btn-navy btn-sm" id="pc-test">Testar agora</button>
      <div id="pc-result" class="mt"></div>
    </div>

    <div class="card">
      <h3>Passo 4 · Contas dos mototaxistas ${c.split_available
      ? '<span class="pill green">liberado</span>' : '<span class="pill gray">aguardando Client ID/Secret</span>'}</h3>
      <p class="muted small mb">Cada parceiro conecta a conta dele pelo próprio aplicativo,
        em Perfil → "Receber direto na minha conta". ${c.connected_drivers} conectado(s).</p>
      <table class="tbl"><thead><tr><th>Mototaxista</th><th>Conta</th><th>Desde</th></tr></thead><tbody>
      ${sp.drivers.map(d => `<tr>
        <td data-l="Mototaxista"><b>${escapeHtml(d.name)}</b></td>
        <td data-l="Conta">${d.connected
        ? `<span class="pill green">conectada</span> ${escapeHtml(d.mp_nickname || '')}`
        : '<span class="pill gray">recebe via repasse</span>'}</td>
        <td data-l="Desde" class="small">${d.mp_connected_at ? fmt.dt(d.mp_connected_at) : '—'}</td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhum parceiro aprovado.</td></tr>'}
      </tbody></table>
    </div>`;

  const copy = async (sel, btn) => {
    try { await navigator.clipboard.writeText($(sel).value); toast('Copiado!', 'ok'); }
    catch { toast('Copie manualmente.', 'err'); }
  };
  $('#wh-copy').onclick = () => copy('#wh-url');
  $('#rd-copy').onclick = () => copy('#rd-url');

  $('#pc-save').onclick = () => withLoading($('#pc-save'), async () => {
    const credentials = {};
    $$('[data-cred]').forEach(i => { if (i.value.trim()) credentials[i.dataset.cred] = i.value.trim(); });
    await api('/api/admin/payment-config', {
      method: 'PUT', body: { credentials, charge_timing: $('#charge-timing').value },
    });
    secPayments();
  }, { okMsg: 'Credenciais salvas (cifradas).' }).catch(() => { });

  $('#pc-test').onclick = () => withLoading($('#pc-test'), async () => {
    const r = await api('/api/admin/payment-config/test', { method: 'POST' });
    $('#pc-result').innerHTML = r.checks.map(c2 => `
      <div class="list-item">
        <span style="font-size:1.2rem">${c2.ok ? '✅' : '⚠️'}</span>
        <div class="li-main"><div class="li-title">${escapeHtml(c2.item)}</div>
          <div class="li-sub">${escapeHtml(c2.detail)}</div></div>
      </div>`).join('') +
      (r.test_mode ? '<div class="testbar mt">Ainda em modo de teste: nenhum valor real é movimentado.</div>'
        : '<div class="testbar ok mt">✅ Operando com dinheiro real.</div>');
  });
}

/* ============ mapas (Mapbox) ============ */
/** Texto da pesquisa nos locais cadastrados (sobrevive ao redesenho da tela). */
let _plSearch = '';
async function secMaps() {
  const m = await api('/api/admin/maps-config');
  const { places, hidden = [] } = await api('/api/admin/places');
  const cred = (k, label, help) => {
    const v = m.credentials[k];
    const origem = v.source === 'banco' ? '<span class="pill green">salva aqui</span>'
      : v.source === 'ambiente' ? '<span class="pill blue">vem do .env</span>'
        : '<span class="pill gray">não configurada</span>';
    const remover = v.source === 'banco'
      ? ` <button class="btn btn-outline btn-sm" data-mk-clear="${k}" type="button"
            style="padding:2px 8px;font-size:.75rem">Remover</button>` : '';
    return `<div class="field">
      <label>${label} ${origem}${remover}</label>
      <input class="input" data-mk="${k}" type="password" autocomplete="off"
        placeholder="${v.filled ? escapeHtml(v.value) : 'cole aqui'}">
      <p class="muted small" style="margin-top:4px">${help}</p>
    </div>`;
  };
  const cacheRows = m.cache.length
    ? m.cache.map(c => `<tr>
        <td data-l="Tipo">${c.kind === 'rota_mapbox' ? 'Rotas (Mapbox)'
        : c.kind === 'rota_google' ? 'Rotas (Google)' : escapeHtml(c.kind)}</td>
        <td data-l="Entradas">${c.entradas}</td>
        <td data-l="Chamadas evitadas"><b style="color:var(--green)">${c.acertos}</b></td>
      </tr>`).join('')
    : '<tr><td class="muted center">Nada em cache ainda.</td></tr>';

  const NOMES = { google: 'Google Maps', mapbox: 'Mapbox', osrm: 'OSRM', osm: 'OpenStreetMap' };
  const pago = p => p === 'google' || p === 'mapbox';
  main().innerHTML = `
    <h2 class="mb">🗺️ Mapas</h2>
    <div class="fin-grid mb">
      <div class="fin-card ${pago(m.active_routing) ? 'in' : 'warn'}">
        <div class="fv">${NOMES[m.active_routing]}</div>
        <div class="fl">Rotas, busca e endereços (backend)</div></div>
      <div class="fin-card ${pago(m.active_visual) ? 'in' : 'warn'}">
        <div class="fv">${NOMES[m.active_visual]}</div>
        <div class="fl">Mapa visual (aplicativos)</div></div>
    </div>
    ${!pago(m.active_routing) ? `<div class="testbar">
      🗺️ ${m.provider === 'osm' && (m.has_server_token || m.has_google_key)
      ? 'OpenStreetMap forçado: as chaves salvas não são usadas.'
      : 'Sem chave do Google nem token do Mapbox: o sistema usa OpenStreetMap/OSRM — mapa real e gratuito.'}
      Baixe a base local de endereços abaixo para a busca ficar completa e instantânea.</div>` : ''}
    ${m.active_routing === 'google' ? `<div class="testbar ok">
      🔎 Busca por nome ligada: passageiros encontram lojas e locais do Google Maps
      dentro da área atendida, além das ruas da base local.</div>` : ''}

    <div class="card">
      <h3>Passo 1 · Criar as chaves do Google Maps <span class="pill ${m.has_google_key ? 'green' : 'gray'}">${m.has_google_key ? 'chave salva' : 'sem chave'}</span></h3>
      <p class="muted small mb">O Google Maps tem o mapa mais completo da cidade (comércio, ruas e números),
        rota de <b>moto</b> e busca de lojas pelo nome. Faça uma vez, no computador:</p>
      <ol class="muted small" style="padding-left:18px;line-height:1.9">
        <li>Entre em <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">console.cloud.google.com</a>
          com a conta Google da empresa e crie um <b>projeto</b> (ex.: "VAIRO").</li>
        <li>Em <a href="https://console.cloud.google.com/billing" target="_blank" rel="noopener">Faturamento</a>,
          vincule um <b>cartão</b> ao projeto. O Google exige, mas há uso gratuito por mês — confira os valores atuais
          na <a href="https://mapsplatform.google.com/pricing/" target="_blank" rel="noopener">página de preços</a>.</li>
        <li>Em <a href="https://console.cloud.google.com/apis/library" target="_blank" rel="noopener">APIs e serviços → Biblioteca</a>,
          ative as 4: <b>Maps JavaScript API</b>, <b>Routes API</b>, <b>Places API (New)</b> e <b>Geocoding API</b>.</li>
        <li>Em <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Credenciais</a> →
          <b>Criar credenciais → Chave de API</b>. Esta é a <b>chave do navegador</b>. Edite-a:
          <i>Restrições do aplicativo</i> → <b>Sites</b> → adicione <b>${escapeHtml(location.origin)}/*</b>;
          <i>Restrições de API</i> → só <b>Maps JavaScript API</b>.</li>
        <li>Crie uma <b>segunda chave</b> — a <b>chave de servidor</b>: <i>Restrições do aplicativo</i> → <b>Nenhuma</b>;
          <i>Restrições de API</i> → <b>Routes API</b>, <b>Places API (New)</b> e <b>Geocoding API</b>.</li>
        <li>Em <a href="https://console.cloud.google.com/billing/budgets" target="_blank" rel="noopener">Orçamentos e alertas</a>,
          crie um <b>alerta de orçamento</b> (ex.: R$ 50/mês) para ser avisado por e-mail antes de qualquer surpresa.</li>
      </ol>
      <p class="muted small">O app também tem tetos mensais próprios, abaixo da cota grátis de cada serviço do Google
        (cartão "💰 Consumo dos mapas", mais abaixo): passou do teto, ele usa o mapa gratuito até o mês virar.</p>
    </div>

    <div class="card">
      <h3>Passo 2 · Colar as chaves e escolher o mapa</h3>
      <p class="muted small mb">Ficam cifradas no banco. Campo em branco não altera o que já está salvo.</p>
      ${cred('GOOGLE_MAPS_BROWSER_KEY', 'Chave do navegador (Google Maps)',
    'A do item 4: desenha o mapa nos aplicativos. Vai para o navegador (é pública por natureza) — por isso a restrição por site.')}
      ${cred('GOOGLE_MAPS_SERVER_KEY', 'Chave de servidor (Google)',
    'A do item 5: rotas, busca de lojas e endereços. Usada só pelo servidor; <b>nunca</b> vai para o navegador.')}
      <div class="field">
        <label>Provedor de mapas</label>
        <select class="input" id="mp-provider">
          <option value="auto" ${m.provider === 'auto' ? 'selected' : ''}>Automático — Google Maps se houver chave; senão Mapbox; senão OpenStreetMap</option>
          <option value="google" ${m.provider === 'google' ? 'selected' : ''}>Google Maps (Mapbox e OpenStreetMap de reserva)</option>
          <option value="mapbox" ${m.provider === 'mapbox' ? 'selected' : ''}>Mapbox (não usa o Google)</option>
          <option value="osm" ${m.provider === 'osm' ? 'selected' : ''}>Forçar OpenStreetMap (sem custo)</option>
        </select>
        <p class="muted small" style="margin-top:4px">Deixe em <b>Automático</b>: com a chave do Google salva, o Google é usado.</p>
      </div>
      <details class="mt">
        <summary class="small" style="cursor:pointer"><b>Reserva opcional: Mapbox</b> (só se quiser um segundo provedor pago)</summary>
        <ol class="muted small mt" style="padding-left:18px;line-height:1.9">
          <li>Crie a conta em <a href="https://account.mapbox.com/" target="_blank" rel="noopener">account.mapbox.com</a>
            (há franquia gratuita mensal — confira os limites atuais na página de preços).</li>
          <li>Na página <b>Tokens</b>, copie o <b>Default public token</b> (começa com <b>pk.</b>).</li>
          <li>Se restringir o token por URL, crie um <b>segundo token sem restrição</b> para o servidor.</li>
        </ol>
        ${cred('MAPBOX_PUBLIC_TOKEN', 'Token público do Mapbox (pk.)',
    'Desenha o mapa quando o Mapbox é o provedor (ou quando o Google falha).')}
        ${cred('MAPBOX_SERVER_TOKEN', 'Token de servidor do Mapbox (opcional)',
    'Só se o token público tiver restrição de URL. Usado apenas pelo servidor.')}
        ${cred('GOOGLE_GEOCODING_KEY', 'Chave do Google só para números de casa (opcional)',
    'Só para quem usa o Mapbox como provedor. Com o Google Maps configurado acima, deixe em branco — a chave de servidor já faz isso.')}
        <div class="field">
          <label>Estilo do mapa (Mapbox)</label>
          <select class="input" id="mp-style">
            ${Object.entries(m.styles).map(([url, nome]) =>
      `<option value="${escapeHtml(url)}" ${m.style === url ? 'selected' : ''}>${escapeHtml(nome)}</option>`).join('')}
          </select>
        </div>
      </details>
      <div class="field mt"><label>Validade do cache de rotas (horas)</label>
        <input class="input" id="ch-route" type="number" min="0" max="8760" value="${m.cache_hours.route}">
        <p class="muted small" style="margin-top:4px">A mesma rota não é pedida duas vezes ao provedor
          dentro desse prazo (no Google, no máximo 30 dias). Use 0 para desligar.</p></div>
      <button class="btn btn-primary" id="mp-save">Salvar chaves e configuração</button>
    </div>

    <div class="card">
      <h3>Passo 3 · Testar em ${escapeHtml(m.city_name)}</h3>
      <p class="muted small mb">Faz uma chamada real de mapa, rota de moto, busca e endereço por GPS em cada
        provedor configurado, usando o centro da cidade. Tudo precisa aparecer com ✅. Depois, abra o app do
        passageiro (feche e abra de novo) e confira o mapa.</p>
      ${m.browser_error ? `<div class="testbar danger mb" style="display:block;line-height:1.5">
        ⚠️ <b>O mapa do Google foi recusado no app</b> em ${new Date(m.browser_error.at).toLocaleString('pt-BR')}
        ${m.browser_error.origin ? `(endereço <b>${escapeHtml(m.browser_error.origin)}</b>)` : ''}:<br>
        ${escapeHtml(googleKeyProblem(m.browser_error.code, m.browser_error.origin || location.origin))}
        <span class="muted small">· código do Google: ${escapeHtml(m.browser_error.code)}.
        Depois de corrigir no Google Cloud, espere uns 5 minutos e abra o app de novo.</span></div>` : ''}
      <button class="btn btn-navy btn-sm" id="mp-test">Testar agora</button>
      <div id="mp-result" class="mt"></div>
    </div>

    <div class="card">
      <h3>📍 Base local de endereços <span class="pill ${m.address_base.total ? 'green' : 'gray'}">
        ${m.address_base.total ? m.address_base.total + ' endereços' : 'não baixada'}</span></h3>
      <p class="muted small mb">Baixa <b>todas as ruas, bairros e estabelecimentos</b> da cidade
        do OpenStreetMap e guarda no banco. A busca de endereços passa a ser instantânea e
        completa, <b>sem chave de API e sem custo</b>. Refaça de vez em quando (ex.: a cada
        6 meses) para pegar ruas novas.</p>
      ${m.address_base.total ? `<div class="fin-grid mb">
        <div class="fin-card in"><div class="fv">${m.address_base.ruas}</div><div class="fl">Ruas</div></div>
        <div class="fin-card in"><div class="fv">${m.address_base.bairros}</div><div class="fl">Bairros</div></div>
        <div class="fin-card in"><div class="fv">${m.address_base.locais}</div><div class="fl">Locais</div></div>
      </div>
      <p class="muted small mb">Última atualização: ${m.address_base.updated_at
      ? new Date(m.address_base.updated_at).toLocaleString('pt-BR') : '—'}</p>` : ''}
      <button class="btn btn-primary" id="mp-import-base">
        ${m.address_base.total ? 'Atualizar base de endereços' : 'Baixar base de endereços agora'}</button>
      <div id="mp-base-result" class="mt"></div>
    </div>

    <div class="card">
      <h3>🏠 Endereços oficiais do IBGE (CNEFE) <span class="pill ${m.address_base.ibge_updated_at ? 'green' : 'gray'}">
        ${m.address_base.numeros} números de casa</span></h3>
      <p class="muted small mb">O Cadastro Nacional de Endereços do IBGE (Censo 2022, dados abertos) tem
        <b>cada endereço da cidade, número por número, com coordenadas</b>. Importar faz "Rua X, 123" cair na casa
        certa e acrescenta as ruas e bairros que o OpenStreetMap não tem. Casas <b>não</b> viram locais com nome.
        Nada que já existe é sobrescrito, e "Atualizar base" (OpenStreetMap) não apaga o que veio do IBGE.</p>
      <ol class="muted small mb" style="padding-left:18px;line-height:1.7">
        <li>Baixe o arquivo do município no site do IBGE:
          <a href="https://ftp.ibge.gov.br/Cadastro_Nacional_de_Enderecos_para_Fins_Estatisticos/Censo_Demografico_2022/Arquivos_CNEFE/CSV/Municipio/41_PR/4102000_ASSIS_CHATEAUBRIAND.zip" target="_blank" rel="noopener">4102000_ASSIS_CHATEAUBRIAND.zip</a>
          e descompacte.</li>
        <li>Escolha o arquivo <b>.csv</b> abaixo. Primeiro aparece só a prévia.</li>
      </ol>
      <input type="file" id="cnefe-file" accept=".csv,text/csv" class="input">
      <div id="cnefe-result" class="mt"></div>
      ${m.address_base.ibge_updated_at ? `<p class="muted small mt">Última importação do IBGE: ${new Date(m.address_base.ibge_updated_at).toLocaleString('pt-BR')}</p>` : ''}
    </div>

    <div class="card">
      <h3>🏪 Estabelecimentos cadastrados à mão
        <span class="pill ${places.length ? 'green' : 'gray'}">${places.length}</span></h3>
      <p class="muted small mb">O OpenStreetMap não conhece todo comércio da cidade. Cadastre aqui
        o que faltar — <b>Mercado Lorena, Advocacia Fulano, Mecânica do João…</b> — e o local
        aparece na busca dos passageiros na mesma hora. Sobrevive às atualizações da base.</p>
      ${places.length ? `
        <input class="input" id="pl-search" type="search" autocomplete="off"
          placeholder="🔎 Pesquisar pelo nome, palavra-chave ou endereço" aria-label="Pesquisar locais cadastrados">
        <p class="muted small mt" id="pl-count"></p>
        <div id="pl-list" class="pl-list"></div>` : ''}
      <h3 class="mt">Adicionar local</h3>
      <div class="field"><label>Nome do estabelecimento</label>
        <input class="input" id="pl-name" placeholder="ex.: Mercado Lorena"></div>
      <div class="field"><label>Palavras-chave (como as pessoas procuram)</label>
        <input class="input" id="pl-tags" placeholder="ex.: mercado supermercado mercadinho"></div>
      <div class="field"><label>Onde fica (endereço, ou cole coordenadas "lat, lng")</label>
        <input class="input" id="pl-ref" placeholder="ex.: Avenida Tupassi 450 — ou -24.4156, -53.5216"></div>
      <button class="btn btn-navy btn-sm" id="pl-locate">1 · Localizar no mapa</button>
      <div id="pl-options" class="mt"></div>
      <button class="btn btn-primary mt" id="pl-save" disabled>2 · Salvar local</button>
    </div>

    <div class="card">
      <h3>📥 Importar planilha de locais</h3>
      <p class="muted small mb">Arquivo CSV (separado por ; ou ,) com cabeçalho. Colunas reconhecidas:
        <b>nome</b>, <b>latitude</b>, <b>longitude</b> (obrigatórias) e, se houver, categoria, palavras_chave,
        logradouro, numero, bairro, fonte. Primeiro o sistema <b>só confere</b> e mostra o que aconteceria;
        nada é gravado até você confirmar. Locais que já existem ou parecem duplicados (nome parecido a menos de
        80 m) <b>não</b> são importados nem sobrescritos.</p>
      <input type="file" id="imp-file" accept=".csv,text/csv" class="input">
      <div id="imp-preview" class="mt"></div>
    </div>

    ${hidden.length ? `<div class="card">
      <h3>🙈 Ocultos da busca dos passageiros <span class="pill gray">${hidden.length}</span></h3>
      <p class="muted small mb">Registros do OpenStreetMap com nome vago (“Escola”, “Trilha”) ou com cara
        de casa particular (“Casa do Fulano”). Continuam na base, só não aparecem na busca. Se algum
        for um lugar real e útil, cadastre-o acima com o nome completo.</p>
      ${hidden.map(h => `<div class="list-item"><div class="li-main">
        <div class="li-title">${escapeHtml(h.name)}</div>
        <div class="li-sub">${escapeHtml(h.reason)}${h.detail ? ' · ' + escapeHtml(h.detail) : ''}</div></div></div>`).join('')}
    </div>` : ''}


    <div class="card">
      <h3>Economia por cache de rotas</h3>
      <table class="tbl"><thead><tr><th>Tipo</th><th>Entradas</th><th>Chamadas evitadas</th></tr></thead>
        <tbody>${cacheRows}</tbody></table>
      <button class="btn btn-outline btn-sm mt" id="mp-clear">Limpar cache</button>
    </div>

    <div class="card">
      <h3>Rotas calculadas por procedência</h3>
      <table class="tbl"><thead><tr><th>Provedor</th><th>Modo</th><th>Corridas</th></tr></thead><tbody>
      ${m.usage.length ? m.usage.map(u => `<tr>
        <td data-l="Provedor">${escapeHtml(u.provider)}</td>
        <td data-l="Modo">${u.mode === 'two_wheeler' ? '🏍️ motocicleta'
      : u.mode === 'drive' ? '🛣️ por ruas' : '📏 estimativa'}</td>
        <td data-l="Corridas">${u.qtd}</td></tr>`).join('')
      : '<tr><td class="muted center">Nenhuma corrida registrada ainda.</td></tr>'}
      </tbody></table>
    </div>`;

  $('#mp-save').onclick = () => withLoading($('#mp-save'), async () => {
    const credentials = {};
    $$('[data-mk]').forEach(i => { if (i.value.trim()) credentials[i.dataset.mk] = i.value.trim(); });
    await api('/api/admin/maps-config', {
      method: 'PUT',
      body: {
        credentials, provider: $('#mp-provider').value, style: $('#mp-style').value,
        cache_hours: { route: $('#ch-route').value },
      },
    });
    secMaps();
  }, { okMsg: 'Configuração de mapas salva.' }).catch(() => { });


  // -------- estabelecimentos manuais --------
  let plCoord = null;
  $('#pl-locate').onclick = () => withLoading($('#pl-locate'), async () => {
    const ref = $('#pl-ref').value.trim();
    if (!ref) { toast('Informe o endereço ou as coordenadas.', 'err'); return; }
    const coordMatch = ref.match(/^(-?\d{1,2}[.,]\d+)\s*[,;]\s*(-?\d{1,3}[.,]\d+)$/);
    const box = $('#pl-options');
    if (coordMatch) {
      plCoord = { lat: Number(coordMatch[1].replace(',', '.')), lng: Number(coordMatch[2].replace(',', '.')) };
      box.innerHTML = `<div class="testbar">📍 Coordenada definida: ${plCoord.lat.toFixed(5)}, ${plCoord.lng.toFixed(5)}</div>`;
      $('#pl-save').disabled = false;
      return;
    }
    const r = await api('/api/geo/search?q=' + encodeURIComponent(ref));
    if (!r.results.length) {
      box.innerHTML = '<div class="testbar">Nada encontrado — tente outro endereço ou cole as coordenadas (no Google Maps do celular: toque e segure no ponto → os números aparecem em cima).</div>';
      $('#pl-save').disabled = true; plCoord = null;
      return;
    }
    box.innerHTML = '<p class="muted small">Escolha o ponto de referência:</p>' +
      r.results.slice(0, 5).map((x, i) => `
      <label class="list-item" style="cursor:pointer">
        <input type="radio" name="pl-opt" value="${i}">
        <div class="li-main"><div class="li-title">${escapeHtml(x.text)}</div>
          <div class="li-sub">${x.needs_details ? escapeHtml(x.secondary || 'Google Maps')
        : (x.distance_m / 1000).toFixed(1) + ' km do centro'}</div></div>
      </label>`).join('');
    box.querySelectorAll('input[name="pl-opt"]').forEach(inp => {
      inp.onchange = async () => {
        let x = r.results[Number(inp.value)];
        // sugestão do Google: a posição é buscada na escolha
        if (x.needs_details && x.place_id) {
          $('#pl-save').disabled = true; plCoord = null;
          try {
            x = (await api(`/api/geo/place?place_id=${encodeURIComponent(x.place_id)}&text=${encodeURIComponent(x.text)}`)).place;
          } catch (e) { toast(e.message, 'err'); return; }
          if (!inp.checked) return;                  // outra opção foi escolhida no meio do caminho
        }
        plCoord = { lat: x.lat, lng: x.lng };
        $('#pl-save').disabled = false;
      };
    });
  }).catch(() => { });

  $('#pl-save').onclick = () => withLoading($('#pl-save'), async () => {
    const name = $('#pl-name').value.trim();
    if (!name) { toast('Informe o nome do estabelecimento.', 'err'); return; }
    if (!plCoord) { toast('Localize o ponto primeiro.', 'err'); return; }
    // coordenadas não são endereço: o passageiro vê só o nome do local
    const ref = $('#pl-ref').value.trim();
    const isCoord = /^-?\d{1,3}([.,]\d+)?\s*[,;\s]\s*-?\d{1,3}([.,]\d+)?$/.test(ref);
    const body = { name, tags: $('#pl-tags').value.trim() || null, detail: (!isCoord && ref) || null,
      lat: plCoord.lat, lng: plCoord.lng };
    try {
      await api('/api/admin/places', { method: 'POST', body });
    } catch (e) {
      if (e.status !== 409) throw e;
      // já existe: só grava se a central confirmar que é para substituir / que é outro lugar
      const ok = await confirmModal('Local parecido já cadastrado', `${e.message} Gravar mesmo assim?`, 'Gravar mesmo assim');
      if (!ok) throw new Error('Nada foi gravado.');
      await api('/api/admin/places', { method: 'POST', body: { ...body, replace: true } });
    }
    secMaps();
  }, { okMsg: 'Local salvo! Já aparece na busca dos passageiros.' }).catch(() => { });

  $('#cnefe-file').onchange = async () => {
    const f = $('#cnefe-file').files[0];
    $('#cnefe-file').value = '';
    if (!f) return;
    const box = $('#cnefe-result');
    box.innerHTML = '<div class="spinner"></div>';
    // o arquivo do IBGE vem em Latin-1 (acentos)
    const csv = new TextDecoder('windows-1252').decode(await f.arrayBuffer());
    const show = (r, done) => {
      box.innerHTML = `<p><b>${done ? 'Importação concluída' : 'Prévia (nada foi gravado ainda)'}</b> — ${r.linhas} endereços no arquivo, ${r.usadas} usados.</p>
        <div class="fin-grid mb">
          <div class="fin-card in"><div class="fv">${r.numeros.novos}</div><div class="fl">Números de casa ${done ? 'gravados' : 'novos'}</div></div>
          <div class="fin-card in"><div class="fv">${r.ruas.novas}</div><div class="fl">Ruas ${done ? 'gravadas' : 'novas'}</div></div>
          <div class="fin-card in"><div class="fv">${r.localidades.novas}</div><div class="fl">Bairros/loteamentos ${done ? 'gravados' : 'novos'}</div></div>
        </div>
        <p class="muted small">Já existiam: ${r.ruas.ja_existem} ruas, ${r.localidades.ja_existem} bairros, ${r.numeros.ja_existem} números.
          Ignorados: ${r.ignoradas.fora_da_area} fora da área atendida (distritos), ${r.ignoradas.coordenada_imprecisa} com posição imprecisa,
          ${r.ignoradas.tipo_de_logradouro_invalido} com tipo de logradouro inválido, ${r.ruas.poucos_enderecos} ruas com menos de 3 endereços,
          ${r.localidades.nome_ambiguo + r.localidades.poucos_enderecos} localidades com nome ambíguo ou poucos endereços.</p>
        ${r.exemplos.localidades_novas.length ? `<p class="small">Bairros/loteamentos: ${r.exemplos.localidades_novas.map(escapeHtml).join(', ')}</p>` : ''}
        ${r.exemplos.ruas_novas.length ? `<p class="small">Algumas ruas: ${r.exemplos.ruas_novas.map(escapeHtml).join(', ')}…</p>` : ''}
        ${!done ? '<button class="btn btn-primary mt" id="cnefe-go">Importar</button>' : ''}`;
      const go = $('#cnefe-go');
      if (go) go.onclick = () => withLoading(go, async () => {
        show(await api('/api/admin/cnefe/import', { method: 'POST', body: { csv, dry_run: false } }), true);
      }, { okMsg: 'Endereços do IBGE importados.' }).catch(() => { });
    };
    try { show(await api('/api/admin/cnefe/import', { method: 'POST', body: { csv, dry_run: true } }), false); }
    catch (e) { box.innerHTML = `<p class="err-text">${escapeHtml(e.message)}</p>`; }
  };

  $('#imp-file').onchange = () => {
    const f = $('#imp-file').files[0];
    $('#imp-file').value = '';          // permite escolher o mesmo arquivo de novo (nova conferência)
    importPlacesFile(f);
  };

  // -------- pesquisa nos locais cadastrados --------
  const PL_MAX = 50;                              // a lista não desenha milhares de uma vez
  const plNorm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const plIndex = places.map(p => ({ p, text: plNorm(`${p.name} ${p.tags || ''} ${p.detail || ''}`) }));
  const renderPlaces = () => {
    const list = $('#pl-list');
    if (!list) return;
    const words = plNorm($('#pl-search').value).split(/\s+/).filter(Boolean);
    const found = words.length ? plIndex.filter(x => words.every(w => x.text.includes(w))) : plIndex;
    const shown = found.slice(0, PL_MAX);
    $('#pl-count').textContent = words.length
      ? `${found.length} de ${places.length} encontrado${found.length === 1 ? '' : 's'}`
        + (found.length > PL_MAX ? ` — mostrando os ${PL_MAX} primeiros; refine a pesquisa` : '')
      : places.length > PL_MAX
        ? `${places.length} locais — mostrando os ${PL_MAX} primeiros (em ordem alfabética). Pesquise para achar um específico.`
        : `${places.length} locais`;
    list.innerHTML = shown.length ? shown.map(({ p }) => `
      <div class="list-item">
        <span style="font-size:1.1rem">📌</span>
        <div class="li-main"><div class="li-title">${escapeHtml(p.name)}</div>
          <div class="li-sub">${escapeHtml(p.tags || '')}${p.detail ? ' · ' + escapeHtml(p.detail) : ''}</div></div>
        <button class="btn btn-outline btn-sm" data-pl-del="${p.id}">Remover</button>
      </div>`).join('')
      : '<p class="muted small">Nenhum local encontrado com essa pesquisa.</p>';
  };
  if ($('#pl-search')) {
    $('#pl-search').value = _plSearch;            // mantém a pesquisa depois de remover um local
    $('#pl-search').addEventListener('input', () => { _plSearch = $('#pl-search').value; renderPlaces(); });
    renderPlaces();
    $('#pl-list').addEventListener('click', async e => {
      const btn = e.target.closest('[data-pl-del]');
      if (!btn) return;
      if (!await confirmModal('Remover local', 'Remover este estabelecimento da busca?')) return;
      await api('/api/admin/places/' + btn.dataset.plDel, { method: 'DELETE' });
      toast('Local removido.', 'ok');
      secMaps();
    });
  }

  $$('[data-mk-clear]').forEach(btn => {
    btn.onclick = async () => {
      const k = btn.dataset.mkClear;
      const nome = k.includes('GOOGLE') ? 'chave do Google' : k.includes('PUBLIC') ? 'token público' : 'token de servidor';
      const efeito = k === 'GOOGLE_GEOCODING_KEY'
        ? 'Os números de casa voltam a depender do Mapbox ou do ajuste do pino.'
        : k.includes('GOOGLE') ? 'Sem ela, o Google Maps deixa de ser usado nessa parte e o sistema volta para o Mapbox ou o OpenStreetMap.'
          : 'Sem token, o sistema volta a usar o OpenStreetMap.';
      if (!await confirmModal('Remover credencial', `Remover ${k.includes('GOOGLE') ? 'a' : 'o'} ${nome} salv${k.includes('GOOGLE') ? 'a' : 'o'}? ${efeito}`)) return;
      await api('/api/admin/maps-config', { method: 'PUT', body: { credentials: { [k]: '' } } });
      toast('Credencial removida.', 'ok');
      secMaps();
    };
  });

  $('#mp-import-base').onclick = () => withLoading($('#mp-import-base'), async () => {
    $('#mp-base-result').innerHTML =
      '<p class="muted small">Baixando do OpenStreetMap… pode levar até 2 minutos.</p>';
    try {
      const r = await api('/api/admin/maps-config/import-base', { method: 'POST' });
      toast(`Base baixada: ${r.ruas} ruas, ${r.bairros} bairros, ${r.locais} locais.`, 'ok');
      secMaps();
    } catch (e) {
      $('#mp-base-result').innerHTML = '';
      throw e;
    }
  }).catch(() => { });

  $('#mp-test').onclick = () => withLoading($('#mp-test'), async () => {
    const r = await api('/api/admin/maps-config/test', { method: 'POST' });
    $('#mp-result').innerHTML = r.checks.map(c => `
      <div class="list-item">
        <span style="font-size:1.2rem">${c.ok ? '✅' : '⚠️'}</span>
        <div class="li-main"><div class="li-title">${escapeHtml(c.item)}</div>
          <div class="li-sub">${escapeHtml(c.detail)}</div></div>
      </div>`).join('');
  });

  $('#mp-clear').onclick = () => withLoading($('#mp-clear'), async () => {
    const r = await api('/api/admin/maps-config/clear-cache', { method: 'POST' });
    toast(`${r.removed} entrada(s) removida(s).`, 'ok');
    secMaps();
  });

  renderGeoUsage();
}

/** Consumo do Google no mês e tetos (o app nunca passa da cota grátis). */
async function renderGeoUsage() {
  let card = document.getElementById('geo-usage');
  if (!card) {
    card = document.createElement('div');
    card.className = 'card'; card.id = 'geo-usage';
    main().appendChild(card);
  }
  const u = await api('/api/admin/geo-usage').catch(e => ({ error: e.message }));
  if (u.error) { card.innerHTML = `<h3>💰 Consumo do Google</h3><p class="muted">${escapeHtml(u.error)}</p>`; return; }
  card.innerHTML = `<h3>💰 Consumo dos mapas (Google e Mapbox) — mês ${escapeHtml(u.month)}</h3>
    <p class="muted small mb">Cada chamada paga ao Google ou ao Mapbox é contada. Ao chegar no teto, o app passa a usar o
      OpenStreetMap até o mês virar (dia 1º, horário do Pacífico) — sem cobrança surpresa.
      O teto não pode passar da cota grátis do serviço. Configure também cotas e alerta de orçamento no Google Cloud (ver README).</p>
    ${u.apis.map(a => `<div class="list-item">
      <div class="li-main"><div class="li-title">${escapeHtml(a.label)} ${a.blocked ? '<span class="pill red">teto atingido: usando OSM</span>' : ''}</div>
        <div class="li-sub">${a.used} de ${a.cap} (cota grátis: ${a.free.toLocaleString('pt-BR')}/mês) · ${escapeHtml(a.sku)}</div>
        <div class="bar" style="height:6px;border-radius:4px;background:var(--card-2);margin-top:6px">
          <div style="height:6px;border-radius:4px;width:${a.pct}%;background:${a.pct >= 90 ? 'var(--red)' : a.pct >= 70 ? 'var(--amber)' : 'var(--green)'}"></div></div></div>
      <input class="input" style="width:96px" type="number" min="0" max="${a.free}" value="${a.cap}" data-cap="${a.api}" aria-label="Teto mensal: ${escapeHtml(a.label)}">
    </div>`).join('')}
    <button class="btn btn-outline btn-sm mt" type="button" id="geo-caps-save">Salvar tetos</button>`;
  $('#geo-caps-save').onclick = () => withLoading($('#geo-caps-save'), async () => {
    const body = {};
    $$('[data-cap]', card).forEach(i => { body[i.dataset.cap] = Number(i.value); });
    await api('/api/admin/geo-usage', { method: 'PUT', body });
    renderGeoUsage();
  }, { okMsg: 'Tetos salvos e registrados na auditoria.' }).catch(() => { });
}

/* ============ saques dos mototaxistas ============ */
const WD_PT = { aguardando_aprovacao: ['Aguardando aprovação', 'yellow'], aprovado: ['Aprovado', 'blue'],
  em_processamento: ['Em processamento', 'blue'], pago: ['Pago', 'green'], rejeitado: ['Rejeitado', 'red'], cancelado: ['Cancelado', 'gray'] };

async function renderWithdrawals(filter = 'abertos') {
  const card = document.getElementById('wd-card');
  if (!card) return;
  let r;
  try { r = await api(`/api/admin/withdrawals?status=${encodeURIComponent(filter)}`); }
  catch (e) { card.innerHTML = `<p class="muted">${escapeHtml(e.message)}</p>`; return; }
  const t = r.totals;
  card.innerHTML = `
    <h3>💸 Saques dos mototaxistas</h3>
    <div class="fin-grid mb">
      <div class="fin-card in"><div class="fv">${fmt.money(t.commission_cents)}</div><div class="fl">Comissão da plataforma (pagamentos reais)</div></div>
      <div class="fin-card warn"><div class="fv">${fmt.money(t.cash_commission_pending_cents)}</div><div class="fl">Comissão de dinheiro a receber</div></div>
      <div class="fin-card out"><div class="fv">${fmt.money(t.owed_to_drivers_cents)}</div><div class="fl">Saldo devido aos mototaxistas</div></div>
      <div class="fin-card"><div class="fv">${t.open_withdrawals} · ${fmt.money(t.open_withdrawals_cents)}</div><div class="fl">Saques em aberto</div></div>
    </div>
    ${t.commission_test_cents ? `<p class="muted small">Pagamentos de teste (fora dos totais): comissão ${fmt.money(t.commission_test_cents)}.</p>` : ''}
    <div class="row mb" style="flex-wrap:wrap;gap:6px">
      ${[['abertos', 'Em aberto'], ['pago', 'Pagos'], ['rejeitado', 'Rejeitados'], ['cancelado', 'Cancelados'], ['', 'Todos']].map(([k, l]) =>
        `<button class="chip ${k === filter ? 'yellow' : ''}" data-wdf="${k}">${l}</button>`).join('')}
    </div>
    <table class="tbl"><thead><tr><th>Pedido</th><th>Mototaxista</th><th>Líquido</th><th>Comissão descontada</th><th>Status</th><th></th></tr></thead><tbody>
    ${r.withdrawals.map(w => `<tr>
      <td data-l="Pedido" class="small">${fmt.dt(w.created_at)}<br><span class="muted">${escapeHtml(w.id)}</span></td>
      <td data-l="Mototaxista"><b>${escapeHtml(w.driver_name)}</b>${w.flags.length ? `<br><span class="pill red" title="${escapeHtml(w.flags.join(' '))}">⚠️ ${w.flags.length} alerta(s)</span>` : ''}</td>
      <td data-l="Líquido"><b>${fmt.money(w.amount_cents)}</b></td>
      <td data-l="Comissão">${fmt.money(w.debt_cents)}</td>
      <td data-l="Status"><span class="pill ${WD_PT[w.status][1]}">${WD_PT[w.status][0]}</span>${w.reference ? `<br><span class="small muted">${escapeHtml(w.reference)}</span>` : ''}</td>
      <td><button class="btn btn-outline btn-sm" data-wd="${w.id}">Abrir</button></td>
    </tr>`).join('') || '<tr><td class="muted center" colspan="6">Nenhum saque.</td></tr>'}
    </tbody></table>`;
  $$('[data-wdf]', card).forEach(b => b.onclick = () => renderWithdrawals(b.dataset.wdf));
  $$('[data-wd]', card).forEach(b => b.onclick = () => openWithdrawal(b.dataset.wd, filter));
}

async function openWithdrawal(wid, filter) {
  let d;
  try { d = await api(`/api/admin/withdrawals/${wid}`); } catch (e) { toast(e.message, 'err'); return; }
  const w = d.withdrawal, wal = d.wallet;
  const can = s => ({ approve: ['aguardando_aprovacao'], processing: ['aprovado'], pay: ['aprovado', 'em_processamento'],
    reject: ['aguardando_aprovacao', 'aprovado', 'em_processamento'] })[s].includes(w.status);
  const m = openModal(`
    <h3>💸 Saque de ${escapeHtml(w.driver_name)}</h3>
    <p><span class="pill ${WD_PT[w.status][1]}">${WD_PT[w.status][0]}</span> <span class="muted small">${escapeHtml(w.id)}</span></p>
    ${w.flags.length ? `<div class="testbar danger">${w.flags.map(escapeHtml).join('<br>')}</div>` : ''}
    <div class="wd-preview">
      <div><span>Valor bruto reservado</span><b>${fmt.money(w.gross_cents)}</b></div>
      <div><span>Comissão pendente descontada</span><b>− ${fmt.money(w.debt_cents)}</b></div>
      <div><span>Taxas</span><b>${fmt.money(0)}</b></div>
      <div class="total"><span>Transferir</span><b>${fmt.money(w.amount_cents)}</b></div>
    </div>
    <div class="list-item"><div class="li-main"><div class="li-sub">Pix (${escapeHtml(w.pix_type || '')}) · confira o NOME do titular no app do banco antes de confirmar</div>
      <div class="li-title mono">${escapeHtml(w.pix_key || '—')}</div><div class="li-sub">Titular informado: ${escapeHtml(w.pix_holder || '—')} · telefone ${escapeHtml(w.driver_phone || '—')}</div></div></div>
    <div class="list-item"><div class="li-main"><div class="li-sub">Carteira agora</div>
      <div class="li-title">Saldo ${fmt.money(wal.available_cents)} · comissão pendente ${fmt.money(wal.pending_commission_cents)} · ganhos totais ${fmt.money(wal.totals.net_cents)}</div></div></div>
    <p class="muted small">Pedido ${fmt.dt(w.created_at)}${w.approved_at ? ` · aprovado ${fmt.dt(w.approved_at)}` : ''}${w.paid_at ? ` · pago ${fmt.dt(w.paid_at)} (${escapeHtml(w.reference || '')})` : ''}${w.reason ? ` · ${escapeHtml(w.reason)}` : ''}</p>
    <div class="row mt" style="flex-wrap:wrap;gap:8px">
      ${can('approve') ? '<button class="btn btn-primary btn-sm" data-a="approve">Aprovar</button>' : ''}
      ${can('processing') ? '<button class="btn btn-outline btn-sm" data-a="processing">Marcar em processamento</button>' : ''}
      ${can('pay') ? '<button class="btn btn-green btn-sm" data-a="pay">Registrar pagamento feito</button>' : ''}
      ${can('reject') ? '<button class="btn btn-danger btn-sm" data-a="reject">Rejeitar</button>' : ''}
    </div>`);
  $$('[data-a]', m).forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    let body;
    if (a === 'pay') {
      const ref = await askText('Pagamento feito', 'Identificação do Pix enviado (comprovante, ex.: E2E…)');
      if (!ref) return;
      body = { reference: ref };
    } else if (a === 'reject') {
      const reason = await askText('Rejeitar saque', 'Justificativa (o mototaxista verá)');
      if (!reason) return;
      body = { reason };
    } else if (a === 'approve' && !await confirmModal('Aprovar o saque?', 'Aprovar não é pagar: depois de transferir, registre o pagamento com o comprovante.', 'Aprovar')) return;
    await withLoading(b, async () => {
      await api(`/api/admin/withdrawals/${wid}/${a}`, { method: 'POST', body: body || {} });
      m.close(); renderWithdrawals(filter);
    }, { okMsg: 'Registrado e mototaxista avisado.' }).catch(() => { });
  });
}

/* ============ configurações ============ */
async function secSettings() {
  const { settings: st, fares } = await api('/api/admin/settings');
  const fareRow = f => `
    <div class="card" data-fare="${f.category}">
      <h3>${f.label} ${f.category === 'prioridade' ? '⚡' : '🛵'}</h3>
      <div class="grid2">
        <div class="field"><label>Tarifa base (R$)</label>
          <input class="input" data-k="base" type="number" step="0.01" min="0" value="${(f.base_cents / 100).toFixed(2)}"></div>
        <div class="field"><label>Km inclusos na base</label>
          <input class="input" data-k="included" type="number" step="0.1" min="0" value="${(f.included_m / 1000).toFixed(1)}"></div>
        <div class="field"><label>R$ por km adicional</label>
          <input class="input" data-k="perkm" type="number" step="0.01" min="0" value="${(f.per_km_cents / 100).toFixed(2)}"></div>
      </div>
    </div>`;

  const me = await api('/api/me').catch(() => null);
  main().innerHTML = `
    <h2 class="mb">⚙️ Configurações</h2>
    <div class="card">
      <h3>👤 Minha conta (administrador)</h3>
      <p class="muted mb">E-mail de acesso: <b id="acc-email">${escapeHtml(me?.user?.email || '—')}</b></p>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <button class="btn btn-outline btn-sm" type="button" id="acc-email-btn">Trocar e-mail</button>
        <button class="btn btn-outline btn-sm" type="button" id="acc-pw-btn">Trocar senha</button>
      </div>
    </div>
    <div class="card">
      <h3>Plataforma</h3>
      <div class="grid2">
        <div class="field"><label>Cidade atendida</label><input class="input" id="st-city" value="${escapeHtml(st.city_name)}"></div>
        <div class="field"><label>Comissão da plataforma (%)</label><input class="input" id="st-comm" type="number" min="0" max="50" step="0.5" value="${st.commission_pct}"></div>
        <div class="field"><label>Centro — latitude</label><input class="input" id="st-lat" value="${st.center_lat}"></div>
        <div class="field"><label>Centro — longitude</label><input class="input" id="st-lng" value="${st.center_lng}"></div>
        <div class="field"><label for="st-covmode">Área de atendimento (onde dá para pedir corrida)</label>
          <select class="input" id="st-covmode">
            <option value="estado" ${(st.coverage_mode || 'estado') === 'estado' ? 'selected' : ''}>Paraná inteiro</option>
            <option value="raio" ${st.coverage_mode === 'raio' ? 'selected' : ''}>Só o raio abaixo, a partir do centro da cidade</option>
          </select></div>
        <div class="field"><label>Raio de cobertura (km) — vale no modo "raio"</label><input class="input" id="st-radius" type="number" min="1" value="${st.coverage_radius_km}"></div>
        <div class="field"><label>Raio de despacho (km)</label><input class="input" id="st-dispatch" type="number" min="1" value="${st.dispatch_radius_km}"></div>
        <div class="field"><label>Validade da cotação (min)</label><input class="input" id="st-ttl" type="number" min="1" value="${st.quote_ttl_min}"></div>
        <div class="field"><label>Prazo de análise de cadastro (h)</label><input class="input" id="st-sla" type="number" min="1" value="${st.review_sla_hours}"></div>
        <div class="field"><label>Confirmação do passageiro (s)</label><input class="input" id="st-confirm" type="number" min="1" max="120" value="${st.confirm_window_s}"></div>
        <div class="field"><label>Limite de dívida do mototaxista (R$)</label><input class="input" id="st-debt" type="number" min="0" step="0.01" value="${(Number(st.driver_debt_limit_cents) / 100).toFixed(2)}"></div>
        <div class="field"><label>GPS: precisão máxima aceita (m)</label><input class="input" id="st-acc" type="number" min="10" value="${st.gps_max_accuracy_m}"></div>
        <div class="field"><label>Localização considerada recente (s)</label><input class="input" id="st-fresh" type="number" min="30" value="${st.loc_fresh_s}"></div>
      </div>
      <div class="field"><label>Mensagem de boas-vindas</label><input class="input" id="st-welcome" value="${escapeHtml(st.welcome_message)}"></div>
      <p class="muted small">Alterações de tarifa e comissão valem apenas para corridas novas — o histórico financeiro é preservado.</p>
    </div>
    ${fares.map(fareRow).join('')}
    <div class="card">
      <h3>📄 Empresa nos Termos e na Política de Privacidade</h3>
      <p class="muted small mb">Aparecem nas páginas <a href="/termos" target="_blank">Termos de Uso</a> e
        <a href="/privacidade" target="_blank">Política de Privacidade</a>. Enquanto um advogado não revisar os textos,
        as páginas mostram o aviso de versão preliminar.</p>
      <div class="grid2">
        <div class="field"><label>Responsável: nome (pessoa física) ou razão social</label><input class="input" id="lg-name" value="${escapeHtml(st.company_name || '')}"></div>
        <div class="field"><label>CNPJ (deixe vazio se for pessoa física)</label><input class="input" id="lg-cnpj" value="${escapeHtml(st.company_cnpj || '')}"></div>
        <div class="field"><label>Endereço</label><input class="input" id="lg-addr" value="${escapeHtml(st.company_address || '')}"></div>
        <div class="field"><label>Contato (e-mail ou WhatsApp)</label><input class="input" id="lg-contact" value="${escapeHtml(st.company_contact || '')}"></div>
        <div class="field"><label>Encarregado de dados (LGPD): nome e contato</label><input class="input" id="lg-dpo" value="${escapeHtml(st.dpo_contact || '')}"></div>
        <div class="field"><label>Corrida sem aceite: cancelar após (min, 0 = nunca)</label><input class="input" id="st-reqto" type="number" min="0" max="240" value="${st.request_timeout_min ?? 15}"></div>
      </div>
      <label class="check-row"><input type="checkbox" id="lg-reviewed" ${st.legal_reviewed === '1' ? 'checked' : ''}>
        <span>Os textos foram revisados por um advogado (tira o aviso de versão preliminar).</span></label>
    </div>
    <div class="card">
      <h3>🤖 App Android (Google Play)</h3>
      <p class="muted small mb">Liga o app da Play Store a este site (<a href="/.well-known/assetlinks.json" target="_blank">assetlinks.json</a>).
        Depois do primeiro envio, copie em Play Console → <i>Integridade do app → Assinatura de apps</i> a
        <b>impressão digital SHA-256 da chave de assinatura do app</b> e cole aqui (separe várias por vírgula).
        Sem ela, o app abre com a barra de endereço do navegador.</p>
      <div class="field"><label>Pacote</label><input class="input" id="an-pkg" value="${escapeHtml(st.android_package || 'br.com.vairo.app')}" readonly></div>
      <div class="field"><label>Impressões digitais SHA-256 adicionais</label>
        <textarea class="input" id="an-fps" rows="2" placeholder="AB:CD:…">${escapeHtml(st.android_cert_fingerprints || '')}</textarea></div>
    </div>
    <div class="card">
      <h3>🗂️ Guarda de dados e requisitos do mototaxista</h3>
      <p class="muted small mb">Prazos em dias. <b>0 = não apagar</b> (padrão). Ao ligar, o GPS e o chat de corridas
        encerradas há mais tempo que o prazo são apagados de vez; corridas com ocorrência aberta ficam guardadas.
        Defina os prazos com o advogado e escreva-os na Política de Privacidade.</p>
      <div class="grid2">
        <div class="field"><label>Apagar GPS de corridas encerradas após (dias)</label><input class="input" id="rt-gps" type="number" min="0" max="3650" value="${st.gps_retention_days ?? 0}"></div>
        <div class="field"><label>Apagar chat de corridas encerradas após (dias)</label><input class="input" id="rt-msg" type="number" min="0" max="3650" value="${st.messages_retention_days ?? 0}"></div>
        <div class="field"><label>Cópias diárias do banco guardadas</label><input class="input" id="rt-bkp" type="number" min="1" max="60" value="${st.backup_keep ?? 7}"></div>
        <div class="field"><label>Idade mínima do mototaxista (0 = não confere)</label><input class="input" id="rq-age" type="number" min="0" max="99" value="${st.min_driver_age ?? 21}"></div>
      </div>
    </div>
    <div class="card" id="night-card">
      <h3>🌙 Tarifa noturna</h3>
      <p class="muted small mb">Adicional sobre o preço normal das corridas pedidas nessa faixa, pelo horário de Assis
        Chateaubriand (o relógio do servidor, nunca o do celular). Passageiro e mototaxista veem só o valor final; o
        detalhe aparece aqui na central (Corridas). A comissão da plataforma é calculada sobre o total. Mudanças valem
        só para corridas novas.</p>
      <label class="check-row mb"><input type="checkbox" id="nt-on" ${st.night_fare_enabled === '1' ? 'checked' : ''}>
        <span>Tarifa noturna <b>ativada</b></span></label>
      <div class="grid2">
        <div class="field"><label>Acréscimo (%)</label><input class="input" id="nt-pct" type="number" min="0" max="200" step="1" value="${st.night_fare_pct ?? 60}"></div>
        <div class="field"><label>Início (inclusive)</label><input class="input" id="nt-start" type="time" value="${escapeHtml(st.night_fare_start || '21:00')}"></div>
        <div class="field"><label>Término (a partir desse horário volta ao normal)</label><input class="input" id="nt-end" type="time" value="${escapeHtml(st.night_fare_end || '07:00')}"></div>
      </div>
      <p class="muted small" id="nt-ex"></p>
    </div>
    <button class="btn btn-primary" id="st-save" style="max-width:340px">Salvar configurações</button>
    <p class="muted small mt">Versão do app publicada: <b>${escapeHtml(window.APP_VERSION || '—')}</b>.
      Quem já tem o app instalado recebe a versão nova ao abrir ou voltar para o app.</p>

    <div class="card mt">
      <h3>🧮 Calculadora de corrida</h3>
      <div class="grid2">
        <div class="field"><label>Categoria</label>
          <select class="input" id="calc-cat">${fares.map(f => `<option value="${f.category}">${f.label}</option>`).join('')}</select></div>
        <div class="field"><label>Distância (km)</label><input class="input" id="calc-km" type="number" step="0.1" min="0" value="5"></div>
      </div>
      <label class="check-row mb"><input type="checkbox" id="calc-night"> <span>Simular horário da tarifa noturna</span></label>
      <button class="btn btn-navy btn-sm" id="calc-run">Calcular</button>
      <p class="mt" id="calc-out"></p>
    </div>`;

  const ntEx = () => {
    const pct = Number($('#nt-pct').value) || 0;
    $('#nt-ex').textContent = $('#nt-on').checked
      ? `Exemplo: corrida de ${fmt.money(1000)} pedida às ${$('#nt-start').value || '--:--'} → adicional de ${fmt.money(Math.round(1000 * pct / 100))}, total ${fmt.money(Math.round(1000 * (100 + pct) / 100))}. Às ${$('#nt-end').value || '--:--'} volta ao normal.`
      : 'Desativada: todas as corridas cobram o preço normal.';
  };
  ['#nt-on', '#nt-pct', '#nt-start', '#nt-end'].forEach(sel => $(sel).addEventListener('input', ntEx));
  ntEx();

  $('#acc-email-btn').onclick = () => openChangeEmail($('#acc-email').textContent,
    email => { $('#acc-email').textContent = email; });
  $('#acc-pw-btn').onclick = openChangePassword;

  $('#st-save').onclick = () => withLoading($('#st-save'), async () => {
    const faresBody = $$('[data-fare]').map(card => ({
      category: card.dataset.fare,
      base_cents: Math.round(parseFloat($('[data-k=base]', card).value) * 100),
      included_m: Math.round(parseFloat($('[data-k=included]', card).value) * 1000),
      per_km_cents: Math.round(parseFloat($('[data-k=perkm]', card).value) * 100),
    }));
    await api('/api/admin/settings', {
      method: 'PUT',
      body: {
        settings: {
          city_name: $('#st-city').value, commission_pct: $('#st-comm').value,
          center_lat: $('#st-lat').value, center_lng: $('#st-lng').value,
          coverage_radius_km: $('#st-radius').value, coverage_mode: $('#st-covmode').value, dispatch_radius_km: $('#st-dispatch').value,
          quote_ttl_min: $('#st-ttl').value, review_sla_hours: $('#st-sla').value,
          confirm_window_s: $('#st-confirm').value,
          driver_debt_limit_cents: String(Math.round(parseFloat($('#st-debt').value) * 100)),
          gps_max_accuracy_m: $('#st-acc').value, loc_fresh_s: $('#st-fresh').value,
          welcome_message: $('#st-welcome').value,
          company_name: $('#lg-name').value, company_cnpj: $('#lg-cnpj').value,
          company_address: $('#lg-addr').value, company_contact: $('#lg-contact').value,
          dpo_contact: $('#lg-dpo').value, legal_reviewed: $('#lg-reviewed').checked ? '1' : '0',
          request_timeout_min: $('#st-reqto').value,
          android_cert_fingerprints: $('#an-fps').value.trim(),
          gps_retention_days: $('#rt-gps').value, messages_retention_days: $('#rt-msg').value,
          backup_keep: $('#rt-bkp').value, min_driver_age: $('#rq-age').value,
          night_fare_enabled: $('#nt-on').checked, night_fare_pct: $('#nt-pct').value,
          night_fare_start: $('#nt-start').value, night_fare_end: $('#nt-end').value,
        },
        fares: faresBody,
      },
    });
  }, { okMsg: 'Configurações salvas e registradas na auditoria.' }).catch(() => { });

  $('#calc-run').onclick = () => withLoading($('#calc-run'), async () => {
    const r = await api('/api/admin/calc', {
      method: 'POST',
      body: { category: $('#calc-cat').value, distance_km: parseFloat($('#calc-km').value), night: $('#calc-night').checked },
    });
    $('#calc-out').innerHTML =
      (r.night_cents ? `Valor da corrida ${fmt.money(r.base_price_cents)} + adicional noturno (${r.night_pct}%) ${fmt.money(r.night_cents)} · ` : '') +
      `Passageiro paga: <b>${fmt.money(r.price_cents)}</b> ·
       Plataforma (${r.commission_pct}%): <b>${fmt.money(r.commission_cents)}</b> ·
       Mototaxista recebe: <b style="color:var(--green)">${fmt.money(r.driver_cents)}</b>`;
  });

}

/* ============ avisos para motoristas e passageiros ============ */
async function secAnnouncements() {
  const { items } = await api('/api/admin/announcements');
  main().innerHTML = `
    <h2 class="mb">📣 Avisos</h2>
    <div class="card">
      <h3>Enviar mensagem</h3>
      <div class="field"><label for="ann-type">Tipo</label>
        <select class="input" id="ann-type">
          <option value="aviso">Aviso da VAIRO — chega a todos, mesmo com o app fechado (até 5 por dia)</option>
          <option value="novidade">Novidade ou promoção — só para quem aceitou receber (até 3 por dia)</option>
        </select>
        <p class="muted small" id="ann-type-help" style="margin-top:4px"></p></div>
      <div class="field"><label for="ann-aud">Para quem</label>
        <select class="input" id="ann-aud">
          <option value="driver">Mototaxistas</option>
          <option value="passenger">Passageiros</option>
          <option value="all">Mototaxistas e passageiros</option>
        </select></div>
      <div class="field"><label for="ann-title">Título</label>
        <input class="input" id="ann-title" maxlength="80" placeholder="ex.: Manutenção no app hoje às 23h"></div>
      <div class="field"><label for="ann-body">Mensagem <span class="muted small" id="ann-count">0/300</span></label>
        <textarea class="input" id="ann-body" maxlength="300" rows="4"
          placeholder="ex.: O app ficará fora do ar das 23h às 23h30 para melhorias."></textarea></div>
      <button class="btn btn-primary" type="button" id="ann-send">Enviar</button>
      <p class="muted small mt">Chega como notificação no celular para quem permitiu as notificações da VAIRO
        (com o app fechado ou o mototaxista offline) e fica guardado na central de notificações do app.</p>
    </div>
    <div class="card">
      <h3>Enviados</h3>
      ${items.length ? items.map(a => `
        <div class="list-item">
          <span style="font-size:1.1rem">${a.type === 'aviso' ? '📢' : '📣'}</span>
          <div class="li-main">
            <div class="li-title">${escapeHtml(a.title || '')}</div>
            ${a.body ? `<div class="li-sub">${escapeHtml(a.body)}</div>` : ''}
            <div class="li-sub">${a.type === 'aviso' ? 'Aviso' : 'Novidade'} · ${escapeHtml(a.audience || '—')}
              · ${new Date(a.at).toLocaleString('pt-BR')}${a.admin ? ' · ' + escapeHtml(a.admin) : ''}
              ${a.total != null ? ` · entregue a ${a.sent} de ${a.total}` : ''}
              ${a.phones != null ? ` · ${a.phones} com notificação no celular` : ''}</div>
          </div>
        </div>`).join('') : '<p class="muted small">Nenhum aviso enviado ainda.</p>'}
    </div>`;

  const help = () => {
    $('#ann-type-help').textContent = $('#ann-type').value === 'aviso'
      ? 'Para avisos importantes do serviço (manutenção, mudança de regra, área nova). Ninguém consegue desligar.'
      : 'Para promoções e novidades. Pela LGPD, só recebe quem ativou "Novidades e promoções" nas preferências.';
  };
  $('#ann-type').onchange = help; help();
  $('#ann-body').oninput = () => { $('#ann-count').textContent = `${$('#ann-body').value.length}/300`; };

  const AUD = { driver: 'todos os mototaxistas', passenger: 'todos os passageiros', all: 'todos os mototaxistas e passageiros' };
  $('#ann-send').onclick = async () => {
    const type = $('#ann-type').value, audience = $('#ann-aud').value;
    const title = $('#ann-title').value.trim(), body = $('#ann-body').value.trim();
    if (!title || !body) { toast('Preencha o título e a mensagem.', 'err'); return; }
    const quem = type === 'aviso' ? AUD[audience] : `quem ativou as novidades entre ${AUD[audience]}`;
    if (!await confirmModal('Enviar agora?', `"${title}" vai para ${quem}. Não dá para desfazer.`, 'Enviar')) return;
    await withLoading($('#ann-send'), async () => {
      const r = await api('/api/admin/announcements', { method: 'POST', body: { type, title, body, audience } });
      toast(`Enviado: ${r.sent} de ${r.audience_total} pessoa(s) receberam no app; ${r.phones} com notificação no celular.`, 'ok');
      secAnnouncements();
    }).catch(() => { });
  };
}

/* ============ auditoria ============ */
async function secAudit() {
  const { logs } = await api('/api/admin/audit');
  main().innerHTML = `
    <h2 class="mb">📜 Auditoria</h2>
    <div class="card">
      <table class="tbl"><thead><tr><th>Quando</th><th>Admin</th><th>Ação</th><th>Alvo</th><th>Detalhes</th></tr></thead><tbody>
      ${logs.map(l => `<tr>
        <td data-l="Quando" class="small">${fmt.dt(l.created_at)}</td>
        <td data-l="Admin" class="small">${escapeHtml(l.admin_name || l.admin_id)}</td>
        <td data-l="Ação"><b class="small">${escapeHtml(l.action)}</b></td>
        <td data-l="Alvo" class="small">${escapeHtml(l.target_type || '')} ${escapeHtml((l.target_id || '').slice(-6))}</td>
        <td data-l="Detalhes" class="small">${escapeHtml(l.details || '')}</td>
      </tr>`).join('') || '<tr><td class="muted center">Nenhum registro.</td></tr>'}
      </tbody></table>
    </div>`;
}

/* ============ suporte ============ */
async function secSupport() {
  const { messages } = await api('/api/admin/support');
  main().innerHTML = `
    <h2 class="mb">🛟 Suporte</h2>
    <div class="card">
      ${messages.map(msg => `
        <div class="list-item">
          <div class="li-main">
            <div class="li-title">${escapeHtml(msg.subject)}
              <span class="pill ${msg.status === 'aberto' ? 'yellow' : 'green'}">${msg.status}</span></div>
            <div class="li-sub">${escapeHtml(msg.user_name)} (${msg.user_role}) · ${fmt.dt(msg.created_at)}<br>${escapeHtml(msg.body)}</div>
          </div>
          <button class="btn btn-outline btn-sm" data-reply="${msg.id}">Responder</button>
        </div>`).join('') || '<div class="empty"><div class="eico">🛟</div>Nenhuma mensagem de suporte.</div>'}
    </div>`;
  $$('[data-reply]').forEach(b => b.onclick = async () => {
    const body = await askText('Responder ao usuário', 'Sua resposta', { multiline: true });
    if (!body) return;
    await withLoading(b, async () => {
      await api(`/api/admin/support/${b.dataset.reply}/reply`, { method: 'POST', body: { body } });
      secSupport();
    }, { okMsg: 'Resposta enviada.' }).catch(() => { });
  });
}

/* ============ WhatsApp (API oficial da Meta) ============ */
const WA = { open: null, simPhone: '', timer: null };
const WA_CRED = {
  WA_PHONE_NUMBER_ID: ['ID do número', 'Meta → WhatsApp → Configuração da API → "Identificação do número de telefone"'],
  WA_ACCESS_TOKEN: ['Token de acesso permanente', 'Token do usuário do sistema (não o temporário de 24 h)'],
  WA_APP_SECRET: ['Chave secreta do app', 'Configurações do app → Básico → Chave secreta (confere as mensagens)'],
  WA_VERIFY_TOKEN: ['Token de verificação do webhook', 'Um texto que você inventa e cola igual na Meta'],
};

function waMsgHtml(m, interactive) {
  const mine = m.direction === 'in';
  let p = {};
  try { p = m.payload ? JSON.parse(m.payload) : {}; } catch { }
  let extra = '';
  const btn = (id, title) => interactive
    ? `<button class="btn btn-outline btn-sm" style="margin:4px 4px 0 0" data-wabtn="${escapeHtml(id)}" data-watitle="${escapeHtml(title)}">${escapeHtml(title)}</button>`
    : `<span class="pill">${escapeHtml(title)}</span> `;
  if (!mine && p.buttons) extra = `<div>${p.buttons.buttons.map(b => btn(b.id, b.title)).join('')}</div>`;
  if (!mine && p.list) extra = `<div>${p.list.rows.map(r => btn(r.id, r.title + (r.description ? ' · ' + r.description : ''))).join('')}</div>`;
  if (!mine && p.template) extra = `<div>${(p.template.buttons || []).map(b => btn(b, 'Aceitar corrida')).join('')}</div>`;
  if (!mine && p.location_request && interactive) extra = `<div><button class="btn btn-outline btn-sm" style="margin-top:4px" data-waloc="1">📍 Enviar localização</button></div>`;
  if (!mine && p.location) extra = `<div class="small"><a target="_blank" rel="noopener" href="https://maps.google.com/?q=${p.location.lat},${p.location.lng}">abrir no mapa</a></div>`;
  if (!mine && p.image) extra = `<div><img alt="QR Pix" style="max-width:160px;background:#fff;border-radius:8px;margin-top:4px" src="data:image/png;base64,${escapeHtml(p.image.png_base64)}"></div>`;
  const st = m.status === 'falhou' ? ` · <b style="color:var(--danger)">falhou: ${escapeHtml(m.error || '')}</b>`
    : m.direction === 'out' && m.status ? ` · ${escapeHtml(m.status)}` : '';
  return `<div class="chat-msg ${mine ? 'other' : 'me'}" style="white-space:pre-wrap;max-width:88%;${mine ? '' : 'font-weight:500'}">${escapeHtml(m.body || '').replace(/\*([^*\n]+)\*/g, '<b>$1</b>')}${extra}
    <div class="small" style="opacity:.7;margin-top:2px">${new Date(m.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${m.by_user ? ' · central' : ''}${st}</div></div>`;
}

async function secWhatsapp() {
  clearInterval(WA.timer);
  const d = await api('/api/admin/whatsapp');
  const s = d.settings;
  const credOk = ['WA_PHONE_NUMBER_ID', 'WA_ACCESS_TOKEN', 'WA_APP_SECRET', 'WA_VERIFY_TOKEN'].every(k => d.credentials[k].filled);
  main().innerHTML = `
    <h2 class="mb">💬 WhatsApp</h2>
    <div class="card">
      <h3>Situação ${d.enabled ? '<span class="pill green">Atendendo</span>' : '<span class="pill yellow">Desligado</span>'}</h3>
      <p class="muted small">Clientes pedem corrida pelo número oficial da VAIRO (API oficial da Meta). A corrida é criada no app,
        vai para os mototaxistas online (mais perto primeiro) e, se ninguém aceitar, a VAIRO chama os mototaxistas pelo WhatsApp do cadastro.
        Pagamento só em <b>Pix</b> ou <b>dinheiro</b>.</p>
      <div class="grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:8px">
        <div><b>${d.stats.contacts}</b><div class="muted small">contatos</div></div>
        <div><b>${d.stats.rides_30d}</b><div class="muted small">corridas (30 dias)</div></div>
        <div><b>${d.stats.messages_24h}</b><div class="muted small">mensagens (24 h)</div></div>
        <div><b>${d.stats.failed_24h}</b><div class="muted small">envios com falha (24 h)</div></div>
        <div><b>${d.stats.waiting_human}</b><div class="muted small">esperando atendente</div></div>
      </div>
    </div>

    <div class="card">
      <h3>Conversas</h3>
      ${d.conversations.length ? d.conversations.map(c => `
        <div class="list-item" style="cursor:pointer" data-waconv="${escapeHtml(c.phone)}">
          <span style="font-size:1.1rem">${c.human ? '👩‍💼' : c.phone.startsWith('sim') ? '🧪' : '💬'}</span>
          <div class="li-main">
            <div class="li-title">${escapeHtml(c.name || 'Sem nome')} · ${escapeHtml(c.phone.startsWith('sim') ? 'simulador ' + c.phone.slice(3) : '+' + c.phone)}
              ${c.human ? '<span class="pill yellow">atendente</span>' : ''}${c.blocked ? '<span class="pill red">bloqueado</span>' : ''}</div>
            <div class="li-sub">${escapeHtml((c.last_body || '').slice(0, 90))} · ${new Date(c.updated_at).toLocaleString('pt-BR')}</div>
          </div>
        </div>`).join('') : '<p class="muted small">Nenhuma conversa ainda.</p>'}
      <div id="wa-conv"></div>
    </div>

    <div class="card">
      <h3>🧪 Simulador</h3>
      <p class="muted small">Converse com o robô como se fosse um cliente. Nada vai para a Meta e não tem custo; a corrida criada é de verdade
        no app (os mototaxistas online recebem). Para testar o aceite pelo WhatsApp, use aqui o celular de um mototaxista do cadastro.</p>
      <div class="field"><label for="wa-sim-phone">Número de teste (com DDD)</label>
        <input class="input" id="wa-sim-phone" inputmode="tel" placeholder="44999990000" value="${escapeHtml(WA.simPhone)}"></div>
      <div id="wa-sim-paused"></div>
      <div class="chat-box" id="wa-sim-log" style="max-height:420px;min-height:80px;background:var(--card-2);border-radius:10px;padding:8px"></div>
      <div style="display:flex;gap:6px;margin-top:6px">
        <input class="input" id="wa-sim-text" placeholder="Escreva como o cliente (ex.: oi)" maxlength="1000">
        <button class="btn btn-primary" id="wa-sim-send" type="button">Enviar</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
        <button class="btn btn-outline btn-sm" id="wa-sim-loc" type="button">📍 Enviar localização</button>
        <button class="btn btn-outline btn-sm" id="wa-sim-reset" type="button">Recomeçar conversa</button>
      </div>
    </div>

    <div class="card" id="wa-texts">
      <h3>✏️ Mensagens do robô</h3>
      <p class="muted small">Personalize o que o robô escreve para o cliente e para o mototaxista. As palavras entre chaves, como
        <code>{nome}</code>, são trocadas automaticamente (toque nelas para inserir). Use <code>*negrito*</code> e <code>_itálico_</code> do WhatsApp.
        Texto apagado volta ao padrão.</p>
      <div class="field" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px">
        <label for="wa-support">📞 Número de atendimento humano (WhatsApp)</label>
        <div style="display:flex;gap:6px">
          <input class="input" id="wa-support" inputmode="tel" placeholder="44988285423" value="${escapeHtml(/^\d+$/.test(s.wa_support_phone || '') ? s.wa_support_phone : '')}">
          <button class="btn btn-primary btn-sm" type="button" id="wa-support-save">Salvar</button>
        </div>
        <p class="muted small" style="margin-top:4px">O robô passa este número quando o cliente não consegue pedir (endereço não achado,
          opção errada duas vezes, erro, pedido de atendente). Com DDD; vazio = não passa número. Texto em "Atendimento e avisos".</p>
      </div>
      <div id="wa-texts-body"><div class="spinner"></div></div>
    </div>

    <div class="card">
      <h3>Chamar mototaxistas pelo WhatsApp</h3>
      <p class="muted small">Usa o celular do cadastro de cada mototaxista aprovado. Ele recebe: nome da cliente, endereço e localização de embarque,
        destino e se a corrida <b>já foi paga no Pix</b> ou se deve <b>receber em dinheiro</b>, com o botão <b>Aceitar corrida</b>.
        O primeiro que tocar leva (o mesmo aceite do app); quem tocar depois recebe "outro mototaxista já pegou".</p>
      <div class="field"><label for="wa-mode">Quando chamar</label>
        <select class="input" id="wa-mode">
          <option value="whatsapp" ${s.wa_driver_mode === 'whatsapp' ? 'selected' : ''}>Só nas corridas pedidas pelo WhatsApp</option>
          <option value="todas" ${s.wa_driver_mode === 'todas' ? 'selected' : ''}>Em todas as corridas (app e WhatsApp)</option>
          <option value="desligado" ${s.wa_driver_mode === 'desligado' ? 'selected' : ''}>Não chamar pelo WhatsApp</option>
        </select></div>
      <div class="field"><label for="wa-wait">Esperar aceite no app por (segundos)</label>
        <input class="input" id="wa-wait" type="number" min="0" max="600" value="${escapeHtml(s.wa_driver_fallback_s)}">
        <p class="muted small" style="margin-top:4px">Se não há ninguém online no app, chama na hora.</p></div>
      <div class="field"><label for="wa-max">Quantos mototaxistas chamar por corrida (mais perto primeiro)</label>
        <input class="input" id="wa-max" type="number" min="1" max="50" value="${escapeHtml(s.wa_driver_max)}"></div>
      <div class="field"><label for="wa-radius">Chamar só quem está até (km) do embarque</label>
        <input class="input" id="wa-radius" type="number" min="1" max="300" value="${escapeHtml(s.wa_driver_radius_km || '30')}">
        <p class="muted small" style="margin-top:4px">Pela última posição do mototaxista no app (online ou não). Quem nunca ficou online conta como estando na cidade-sede.</p></div>
      <div class="field"><label for="wa-tpl">Modelo aprovado na Meta (para quem não falou com a VAIRO nas últimas 24 h)</label>
        <input class="input" id="wa-tpl" value="${escapeHtml(s.wa_driver_template)}" placeholder="nova_corrida_vairo">
        <p class="muted small" style="margin-top:4px">Categoria <b>Utilidade</b>, idioma ${escapeHtml(s.wa_template_lang)}, texto com 5 variáveis:
          {{1}} cliente, {{2}} embarque, {{3}} destino, {{4}} pagamento, {{5}} valor do mototaxista; botão de resposta rápida "Aceitar corrida".
          Passo a passo em docs/WHATSAPP.md.</p></div>
      <button class="btn btn-primary" id="wa-save-drv" type="button">Salvar</button>
      <div id="wa-diag" class="mt"></div>
      <div id="wa-calls" class="mt"></div>
    </div>

    <div class="card">
      <h3>Conexão com a Meta</h3>
      <div class="field"><label>URL do webhook (colar na Meta)</label>
        <div style="display:flex;gap:6px"><input class="input" readonly value="${escapeHtml(d.webhook_url)}" id="wa-hook">
          <button class="btn btn-outline btn-sm" type="button" id="wa-copy">Copiar</button></div>
        <p class="muted small" style="margin-top:4px">Campo a assinar no webhook: <b>messages</b>.</p></div>
      ${Object.entries(WA_CRED).map(([k, [label, help]]) => `
        <div class="field"><label for="wa-${k}">${label} ${d.credentials[k].filled ? `<span class="pill green">salvo ${escapeHtml(d.credentials[k].value || '')}${d.credentials[k].source === 'ambiente' ? ' (servidor)' : ''}</span>` : '<span class="pill yellow">falta</span>'}</label>
          <input class="input" id="wa-${k}" type="password" autocomplete="off" placeholder="${d.credentials[k].filled ? 'deixe em branco para manter' : ''}">
          <p class="muted small" style="margin-top:4px">${help}</p></div>`).join('')}
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn btn-primary" id="wa-save-cred" type="button">Salvar chaves</button>
        <button class="btn btn-outline" id="wa-check" type="button">Testar conexão</button>
        ${d.enabled ? '<button class="btn btn-danger" id="wa-toggle" type="button">Desligar atendimento</button>'
          : `<button class="btn btn-primary" id="wa-toggle" type="button" ${credOk ? '' : 'disabled title="Salve as 4 chaves antes"'}>Ligar atendimento</button>`}
      </div>
    </div>`;

  $('#wa-copy').onclick = () => { navigator.clipboard?.writeText(d.webhook_url); toast('URL copiada.', 'ok'); };
  $('#wa-save-cred').onclick = () => withLoading($('#wa-save-cred'), async () => {
    const credentials = {};
    for (const k of Object.keys(WA_CRED)) { const v = $(`#wa-${k}`).value.trim(); if (v) credentials[k] = v; }
    if (!Object.keys(credentials).length) throw new Error('Nada para salvar.');
    await api('/api/admin/whatsapp', { method: 'PUT', body: { credentials } });
    secWhatsapp();
  }, { okMsg: 'Chaves salvas.' }).catch(() => { });
  $('#wa-check').onclick = () => withLoading($('#wa-check'), async () => {
    const r = await api('/api/admin/whatsapp/check', { method: 'POST' });
    toast((r.ok ? '✅ ' : '⚠️ ') + r.detail, r.ok ? 'ok' : 'err');
  }).catch(() => { });
  $('#wa-toggle').onclick = async () => {
    const on = !d.enabled;
    if (on && !await confirmModal('Ligar o atendimento?', 'O robô passa a responder os clientes no número oficial da VAIRO e as corridas vão para os mototaxistas de verdade.', 'Ligar')) return;
    await withLoading($('#wa-toggle'), async () => {
      await api('/api/admin/whatsapp', { method: 'PUT', body: { settings: { wa_enabled: on ? '1' : '0' } } });
      secWhatsapp();
    }, { okMsg: on ? 'Atendimento ligado.' : 'Atendimento desligado.' }).catch(() => { });
  };
  $('#wa-save-drv').onclick = () => withLoading($('#wa-save-drv'), async () => {
    await api('/api/admin/whatsapp', { method: 'PUT', body: { settings: {
      wa_driver_mode: $('#wa-mode').value, wa_driver_fallback_s: $('#wa-wait').value.trim(),
      wa_driver_max: $('#wa-max').value.trim(), wa_driver_template: $('#wa-tpl').value.trim(),
      wa_driver_radius_km: $('#wa-radius').value.trim(),
    } } });
  }, { okMsg: 'Salvo.' }).catch(() => { });

  $('#wa-support-save').onclick = () => withLoading($('#wa-support-save'), async () => {
    await api('/api/admin/whatsapp', { method: 'PUT', body: { settings: { wa_support_phone: $('#wa-support').value } } });
  }, { okMsg: 'Número salvo.' }).catch(() => { });

  waDriverCalls().catch(() => { });
  waDriverDiag().catch(e => { const b = $('#wa-diag'); if (b) b.innerHTML = `<p class="muted small">${escapeHtml(e.message)}</p>`; });

  // ---- textos do robô ----
  waTextsEditor().catch(e => { const b = $('#wa-texts-body'); if (b) b.innerHTML = `<p class="muted small">${escapeHtml(e.message)}</p>`; });

  // ---- simulador ----
  const simKey = () => {
    const digits = $('#wa-sim-phone').value.replace(/\D/g, '');
    WA.simPhone = digits;
    return digits.length >= 10 ? 'sim' + (digits.startsWith('55') ? digits : '55' + digits) : null;
  };
  const renderSim = async () => {
    const key = simKey();
    const box = $('#wa-sim-log');
    if (!box) return;
    if (!key) { box.innerHTML = '<p class="muted small">Informe um número de teste e mande <b>oi</b>.</p>'; return; }
    const r = await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(key)}`);
    box.innerHTML = r.messages.map((m, i) => waMsgHtml(m, i >= r.messages.length - 6)).join('') || '<p class="muted small">Mande <b>oi</b> para começar.</p>';
    box.scrollTop = box.scrollHeight;
    const paused = $('#wa-sim-paused');
    if (paused) {
      paused.innerHTML = r.session?.human ? `<div class="testbar" style="display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:6px">
        <span>⏸️ Robô pausado nesta conversa: a central está atendendo (alguém respondeu pela central ou o cliente pediu atendente).</span>
        <button class="btn btn-primary btn-sm" type="button" id="wa-sim-resume">Devolver ao robô</button></div>` : '';
      const rb = $('#wa-sim-resume');
      if (rb) rb.onclick = () => withLoading(rb, async () => {
        await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(key)}/resolve`, { method: 'POST' });
        renderSim();
      }, { okMsg: 'O robô voltou a responder.' }).catch(() => { });
    }
    $$('#wa-sim-log [data-wabtn]').forEach(b => b.onclick = () => simSend({ button_id: b.dataset.wabtn, button_title: b.dataset.watitle }));
    $$('#wa-sim-log [data-waloc]').forEach(b => b.onclick = sendLoc);
  };
  const simSend = async msg => {
    if (!simKey()) { toast('Informe o número de teste com DDD.', 'err'); return; }
    try {
      await api('/api/admin/whatsapp/simulate', { method: 'POST', body: { phone: WA.simPhone, name: 'Maria Teste', ...msg } });
    } catch (e) { toast(e.message, 'err'); }
    renderSim();
  };
  const sendLoc = async () => {
    const q = await askText('Enviar localização', 'Latitude, longitude (ex.: -24.4156, -53.5216) — copie do Google Maps');
    if (!q) return;
    const m = q.match(/(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)/);
    if (!m) { toast('Use o formato -24.4156, -53.5216', 'err'); return; }
    simSend({ lat: Number(m[1]), lng: Number(m[2]) });
  };
  $('#wa-sim-send').onclick = () => { const t = $('#wa-sim-text').value.trim(); if (!t) return; $('#wa-sim-text').value = ''; simSend({ text: t }); };
  $('#wa-sim-text').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#wa-sim-send').click(); } };
  $('#wa-sim-loc').onclick = sendLoc;
  $('#wa-sim-reset').onclick = () => simSend({ reset: true });
  $('#wa-sim-phone').onchange = renderSim;
  renderSim().catch(() => { });

  // ---- conversa aberta (atendimento) ----
  const openConv = async phone => {
    WA.open = phone;
    const box = $('#wa-conv');
    if (!box) return;
    const r = await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(phone)}`);
    const human = !!r.session?.human, blocked = !!r.contact?.blocked;
    box.innerHTML = `
      <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
      <h3>${escapeHtml(r.contact?.name || 'Sem nome')} · ${escapeHtml(phone.startsWith('sim') ? 'simulador' : '+' + phone)}</h3>
      <div class="chat-box" style="max-height:380px;background:var(--card-2);border-radius:10px;padding:8px" id="wa-conv-log">
        ${r.messages.map(m => waMsgHtml(m, false)).join('')}</div>
      <div style="display:flex;gap:6px;margin-top:6px">
        <input class="input" id="wa-reply" placeholder="Responder como atendente da VAIRO" maxlength="2000">
        <button class="btn btn-primary" id="wa-reply-send" type="button">Enviar</button>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
        ${human ? '<button class="btn btn-outline btn-sm" id="wa-resolve" type="button">Encerrar atendimento (robô volta)</button>' : ''}
        <button class="btn btn-outline btn-sm" id="wa-block" type="button">${blocked ? 'Desbloquear' : 'Bloquear número'}</button>
      </div>
      <p class="muted small mt">${human ? '⏸️ <b>Robô pausado</b>: só a central responde até você tocar em <b>Encerrar atendimento</b>.'
        : 'Ao responder por aqui, o robô <b>pausa</b> nesta conversa até você tocar em Encerrar atendimento.'}
        A Meta só deixa responder em até 24 h depois da última mensagem do cliente.</p>`;
    const log = $('#wa-conv-log'); log.scrollTop = log.scrollHeight;
    $('#wa-reply-send').onclick = () => withLoading($('#wa-reply-send'), async () => {
      const text = $('#wa-reply').value.trim();
      if (!text) return;
      await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(phone)}/send`, { method: 'POST', body: { text } });
      openConv(phone);
    }).catch(() => { });
    $('#wa-reply').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#wa-reply-send').click(); } };
    if (human) $('#wa-resolve').onclick = () => withLoading($('#wa-resolve'), async () => {
      await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(phone)}/resolve`, { method: 'POST' });
      secWhatsapp();
    }, { okMsg: 'Atendimento encerrado.' }).catch(() => { });
    $('#wa-block').onclick = async () => {
      if (!blocked && !await confirmModal('Bloquear este número?', 'O robô deixa de responder a ele.', 'Bloquear', true)) return;
      await api(`/api/admin/whatsapp/conversations/${encodeURIComponent(phone)}/block`, { method: 'POST', body: { blocked: !blocked } });
      openConv(phone);
    };
  };
  $$('[data-waconv]').forEach(el => el.onclick = () => openConv(el.dataset.waconv).catch(e => toast(e.message, 'err')));
  if (WA.open) openConv(WA.open).catch(() => { WA.open = null; });

  // atualiza simulador e conversa aberta enquanto a aba está aberta
  WA.timer = setInterval(() => {
    if (S.section !== 'whatsapp') { clearInterval(WA.timer); return; }
    if (document.activeElement?.id === 'wa-reply' && $('#wa-reply').value) return;
    renderSim().catch(() => { });
  }, 5000);
}

/** Editor dos textos do robô (💬 WhatsApp → Mensagens do robô). */
async function waTextsEditor() {
  const { messages, sample } = await api('/api/admin/whatsapp/messages');
  const box = $('#wa-texts-body');
  if (!box) return;
  const fill = (tpl, vars) => tpl.split('\n').map(line => {
    let had = false, empty = true;
    const out = line.replace(/\{([a-z_]+)\}/g, (m, n) => {
      if (!vars.includes(n)) return m;
      had = true; const v = sample[n] || ''; if (v) empty = false; return v;
    });
    return had && empty && !out.replace(/[\s·,.!:-]/g, '') ? null : out;
  }).filter(l => l !== null).join('\n').replace(/,\s*([!?.])/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  const wa = t => escapeHtml(t).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/_([^_\n]+)_/g, '<i>$1</i>');
  const groups = [...new Set(messages.map(m => m.group))];
  box.innerHTML = groups.map((g, gi) => `
    <details ${gi === 0 ? 'open' : ''} style="border:1px solid var(--line);border-radius:10px;padding:8px 12px;margin-bottom:8px">
      <summary style="cursor:pointer;font-weight:700">${escapeHtml(g)}
        <span class="muted small">· ${messages.filter(m => m.group === g).length} mensagens${messages.some(m => m.group === g && m.custom) ? ' · personalizadas: ' + messages.filter(m => m.group === g && m.custom).length : ''}</span></summary>
      ${messages.filter(m => m.group === g).map(m => `
        <div class="field" style="margin-top:12px" data-wat="${m.key}">
          <label for="wat-${m.key}">${escapeHtml(m.label)} ${m.custom ? '<span class="pill green">personalizada</span>' : '<span class="pill">padrão</span>'}</label>
          <textarea class="input" id="wat-${m.key}" rows="${Math.min(10, Math.max(3, (m.custom || m.default).split('\n').length + 1))}" maxlength="1000">${escapeHtml(m.custom || m.default)}</textarea>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;align-items:center">
            ${m.vars.map(v => `<button type="button" class="btn btn-outline btn-sm" data-watvar="${v}" title="Inserir">{${v}}</button>`).join('')}
            <button type="button" class="btn btn-outline btn-sm" data-watreset style="margin-left:auto">Voltar ao padrão</button>
          </div>
          <div class="small muted" style="margin-top:6px">Prévia:</div>
          <div class="chat-msg me" data-watprev style="white-space:pre-wrap;max-width:100%;font-weight:500;margin-top:2px"></div>
        </div>`).join('')}
    </details>`).join('') + `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;position:sticky;bottom:0;background:var(--card);padding:8px 0">
      <button class="btn btn-primary" type="button" id="wat-save">Salvar mensagens</button>
      <span class="muted small" id="wat-dirty"></span>
    </div>`;
  const byKey = Object.fromEntries(messages.map(m => [m.key, m]));
  const dirty = new Set();
  const refresh = el => {
    const m = byKey[el.dataset.wat];
    const ta = el.querySelector('textarea');
    el.querySelector('[data-watprev]').innerHTML = wa(fill(ta.value.trim() || m.default, m.vars));
    const changed = ta.value.trim() !== (m.custom || m.default).trim();
    changed ? dirty.add(m.key) : dirty.delete(m.key);
    $('#wat-dirty').textContent = dirty.size ? `${dirty.size} alteração(ões) não salva(s)` : '';
  };
  $$('#wa-texts-body [data-wat]').forEach(el => {
    const ta = el.querySelector('textarea');
    ta.oninput = () => refresh(el);
    el.querySelectorAll('[data-watvar]').forEach(b => b.onclick = () => {
      const v = `{${b.dataset.watvar}}`, i = ta.selectionStart ?? ta.value.length;
      ta.value = ta.value.slice(0, i) + v + ta.value.slice(ta.selectionEnd ?? i);
      ta.focus(); ta.selectionStart = ta.selectionEnd = i + v.length; refresh(el);
    });
    el.querySelector('[data-watreset]').onclick = () => { ta.value = byKey[el.dataset.wat].default; refresh(el); };
    refresh(el);
  });
  $('#wat-save').onclick = () => withLoading($('#wat-save'), async () => {
    if (!dirty.size) throw new Error('Nenhuma alteração.');
    const body = {};
    for (const k of dirty) body[k] = $(`#wat-${k}`).value;
    const r = await api('/api/admin/whatsapp/messages', { method: 'PUT', body: { messages: body } });
    toast(`${r.changed.length} mensagem(ns) salva(s). O robô já usa os textos novos.`, 'ok');
    await waTextsEditor();
  }).catch(() => { });
}

/* ============ cupons de desconto ============ */
async function secCoupons() {
  const { coupons, totals, commission_pct } = await api('/api/admin/coupons');
  window.__commissionPct = commission_pct;
  const STATE = {
    ativo: ['green', 'Ativo'], desativado: ['gray', 'Desativado'], expirado: ['red', 'Expirado'],
    agendado: ['yellow', 'Agendado'], esgotado: ['red', 'Esgotado'],
  };
  main().innerHTML = `
    <h2 class="mb">🎟️ Cupons</h2>
    <div class="card">
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">
        <div><b>${totals.active}</b><div class="muted small">cupons ativos</div></div>
        <div><b>${totals.uses_completed}</b><div class="muted small">corridas concluídas com cupom</div></div>
        <div><b>${fmt.money(totals.discount_completed_cents)}</b><div class="muted small">descontos pagos pela VAIRO</div></div>
      </div>
      <p class="muted small mt">O cupom só reduz o que o passageiro paga. <b>O mototaxista recebe igual</b>:
        a comissão e o ganho dele são calculados sobre o preço cheio e a VAIRO cobre o desconto.
        Em dinheiro, o desconto é abatido da comissão que ele deve; se o cupom for maior que a comissão,
        a diferença vira crédito no saldo dele.</p>
      <button class="btn btn-primary mt" type="button" id="cp-new">+ Novo cupom</button>
    </div>
    <div class="card" id="ref-admin"><div class="spinner"></div></div>
    <div class="card">
      <h3>Cupons</h3>
      ${coupons.length ? coupons.map(c => `
        <div class="list-item">
          <span style="font-size:1.2rem">🎟️</span>
          <div class="li-main">
            <div class="li-title">${escapeHtml(c.code)} · ${escapeHtml(c.label)}
              <span class="pill ${STATE[c.state][0]}">${STATE[c.state][1]}</span></div>
            <div class="li-sub">${c.description ? escapeHtml(c.description) + ' · ' : ''}${c.uses}${c.max_uses ? `/${c.max_uses}` : ''} uso(s)
              · ${c.max_per_user} por pessoa${c.first_ride_only ? ' · só 1ª corrida' : ''}
              ${c.min_price_cents ? ` · a partir de ${fmt.money(c.min_price_cents)}` : ''}
              ${c.starts_at ? ` · de ${fmt.dt(c.starts_at)}` : ''}${c.ends_at ? ` · até ${fmt.dt(c.ends_at)}` : ''}
              · descontos: ${fmt.money(c.discount_completed_cents)} · guardado por ${c.saved_by}</div>
          </div>
          <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">
            <button class="btn btn-sm ${c.active ? 'btn-outline' : 'btn-primary'}" data-cp-toggle="${c.id}" data-on="${c.active ? 0 : 1}">${c.active ? 'Desativar' : 'Ativar'}</button>
            <button class="btn btn-outline btn-sm" data-cp-edit="${c.id}">Editar</button>
            <button class="btn btn-outline btn-sm" data-cp-uses="${c.id}">Usos</button>
          </div>
        </div>`).join('') : '<p class="muted small">Nenhum cupom criado ainda.</p>'}
    </div>`;

  $('#cp-new').onclick = () => couponForm(null);
  referralAdmin().catch(e => { const b = $('#ref-admin'); if (b) b.innerHTML = `<p class="muted small">${escapeHtml(e.message)}</p>`; });
  $$('[data-cp-edit]').forEach(b => b.onclick = () => couponForm(coupons.find(c => c.id === b.dataset.cpEdit)));
  $$('[data-cp-toggle]').forEach(b => b.onclick = () => withLoading(b, async () => {
    await api(`/api/admin/coupons/${b.dataset.cpToggle}/active`, { method: 'POST', body: { active: b.dataset.on === '1' } });
    secCoupons();
  }, { okMsg: b.dataset.on === '1' ? 'Cupom ativado.' : 'Cupom desativado.' }).catch(() => { }));
  $$('[data-cp-uses]').forEach(b => b.onclick = async () => {
    const c = coupons.find(x => x.id === b.dataset.cpUses);
    const { uses } = await api(`/api/admin/coupons/${c.id}/uses`);
    const ST = { completed: 'concluída', cancelled: 'cancelada (não conta)' };
    const m = openModal(`
      <h3>Usos do cupom ${escapeHtml(c.code)}</h3>
      ${uses.length ? `<table class="tbl"><thead><tr><th>Quando</th><th>Passageiro</th><th>Mototaxista</th><th>Corrida</th><th>Desconto</th><th>Situação</th></tr></thead><tbody>
        ${uses.map(u => `<tr>
          <td data-l="Quando" class="small">${fmt.dt(u.created_at)}</td>
          <td data-l="Passageiro" class="small">${escapeHtml(u.passenger_name || '')}</td>
          <td data-l="Mototaxista" class="small">${escapeHtml(u.driver_name || '—')}</td>
          <td data-l="Corrida" class="small">${fmt.money(u.price_cents)} · ${escapeHtml(u.payment_method)}</td>
          <td data-l="Desconto" class="small">${fmt.money(u.discount_cents)}</td>
          <td data-l="Situação" class="small">${escapeHtml(ST[u.status] || 'em andamento')}</td>
        </tr>`).join('')}</tbody></table>` : '<p class="muted">Ninguém usou ainda.</p>'}
      <button class="btn btn-outline mt" data-no>Fechar</button>`);
    $('[data-no]', m).onclick = () => m.close();
  });
}

/** Formulário de criar/editar cupom. */
function couponForm(c) {
  const toLocal = ms => {
    if (!ms) return '';
    const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 16);
  };
  const reais = cents => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));
  const m = openModal(`
    <h3>${c ? 'Editar cupom ' + escapeHtml(c.code) : 'Novo cupom'}</h3>
    <form data-cpf>
      <div class="field"><label>Código (o cliente digita)</label>
        <input class="input" name="code" maxlength="20" required style="text-transform:uppercase"
          placeholder="ex.: BEMVINDO" value="${escapeHtml(c?.code || '')}"></div>
      <div class="field"><label>Descrição para o cliente (opcional)</label>
        <input class="input" name="description" maxlength="140" placeholder="ex.: Primeira corrida grátis"
          value="${escapeHtml(c?.description || '')}"></div>
      <div class="field"><label>Tipo</label>
        <select class="input" name="kind">
          <option value="percentual" ${c?.kind === 'percentual' ? 'selected' : ''}>Desconto em % (porcentagem)</option>
          <option value="valor" ${c?.kind === 'valor' ? 'selected' : ''}>Desconto em R$ (valor fixo)</option>
          <option value="gratis" ${c?.kind === 'gratis' ? 'selected' : ''}>Corrida grátis</option>
        </select></div>
      <div class="field" data-k="percentual"><label>Percentual de desconto (%)</label>
        <input class="input" name="percent" type="number" min="1" max="100" step="1" value="${c?.percent ?? 10}"></div>
      <div class="field" data-k="valor"><label>Valor do desconto (R$)</label>
        <input class="input" name="amount" inputmode="decimal" placeholder="5,00" value="${reais(c?.amount_cents)}"></div>
      <div class="field" data-k="percentual gratis"><label>Desconto máximo (R$) — opcional</label>
        <input class="input" name="max_discount" inputmode="decimal" placeholder="ex.: 15,00 (vazio = sem limite)" value="${reais(c?.max_discount_cents)}"></div>
      <div class="field"><label>Vale para corridas a partir de (R$) — opcional</label>
        <input class="input" name="min_price" inputmode="decimal" placeholder="vazio = qualquer valor" value="${reais(c?.min_price_cents)}"></div>
      <div class="row" style="gap:8px">
        <div class="field" style="flex:1"><label>Início — opcional</label>
          <input class="input" name="starts_at" type="datetime-local" value="${toLocal(c?.starts_at)}"></div>
        <div class="field" style="flex:1"><label>Fim — opcional</label>
          <input class="input" name="ends_at" type="datetime-local" value="${toLocal(c?.ends_at)}"></div>
      </div>
      <div class="row" style="gap:8px">
        <div class="field" style="flex:1"><label>Limite total de usos</label>
          <input class="input" name="max_uses" type="number" min="1" placeholder="vazio = sem limite" value="${c?.max_uses ?? ''}"></div>
        <div class="field" style="flex:1"><label>Usos por cliente</label>
          <input class="input" name="max_per_user" type="number" min="1" value="${c?.max_per_user ?? 1}"></div>
      </div>
      <label class="row" style="gap:8px;align-items:center;margin:6px 0">
        <input type="checkbox" name="first_ride_only" ${c?.first_ride_only ? 'checked' : ''}> Só na primeira corrida do cliente</label>
      <label class="row" style="gap:8px;align-items:center;margin:6px 0">
        <input type="checkbox" name="active" ${!c || c.active ? 'checked' : ''}> Ativo (já pode ser usado)</label>
      <p class="muted small" data-cp-preview></p>
      <button class="btn btn-primary mt" type="submit">${c ? 'Salvar' : 'Criar cupom'}</button>
      <button class="btn btn-outline mt" type="button" data-no>Voltar</button>
    </form>`);
  const f = $('[data-cpf]', m);
  const toCents = v => {
    const t = String(v || '').trim().replace(/\./g, '').replace(',', '.');
    if (!t) return null;
    const n = Math.round(Number(t) * 100);
    return Number.isFinite(n) ? n : NaN;
  };
  const sync = () => {
    const k = f.kind.value;
    $$('[data-k]', m).forEach(el => { el.hidden = !el.dataset.k.split(' ').includes(k); });
    const ex = 1500;          // exemplo: corrida de R$ 15,00
    let d = k === 'percentual' ? Math.floor(ex * (Number(f.percent.value) || 0) / 100)
      : k === 'valor' ? (toCents(f.amount.value) || 0) : ex;
    const max = toCents(f.max_discount.value);
    if (k !== 'valor' && max) d = Math.min(d, max);
    d = Math.max(0, Math.min(d, ex));
    const comm = Math.round(ex * (window.__commissionPct || 15) / 100);
    $('[data-cp-preview]', m).innerHTML = `Exemplo numa corrida de ${fmt.money(ex)}: o cliente paga <b>${fmt.money(ex - d)}</b>,
      o mototaxista recebe <b>${fmt.money(ex - comm)}</b> (igual sem cupom) e ${comm - d >= 0
        ? `a VAIRO fica com ${fmt.money(comm - d)}` : `<b>a VAIRO paga ${fmt.money(d - comm)}</b> (o cupom é maior que a comissão)`}.`;
  };
  f.oninput = sync; f.onchange = sync; sync();
  $('[data-no]', m).onclick = () => m.close();
  f.onsubmit = async e => {
    e.preventDefault();
    const dt = v => (v ? new Date(v).getTime() : null);
    const body = {
      code: f.code.value, description: f.description.value, kind: f.kind.value,
      percent: Number(f.percent.value), amount_cents: toCents(f.amount.value),
      max_discount_cents: toCents(f.max_discount.value), min_price_cents: toCents(f.min_price.value),
      starts_at: dt(f.starts_at.value), ends_at: dt(f.ends_at.value),
      max_uses: f.max_uses.value ? Number(f.max_uses.value) : null,
      max_per_user: Number(f.max_per_user.value) || 1,
      first_ride_only: f.first_ride_only.checked, active: f.active.checked,
    };
    await withLoading(f.querySelector('button[type=submit]'), async () => {
      await api(c ? `/api/admin/coupons/${c.id}` : '/api/admin/coupons', { method: c ? 'PUT' : 'POST', body });
      m.close();
      secCoupons();
    }, { okMsg: c ? 'Cupom salvo.' : 'Cupom criado.' }).catch(() => { });
  };
}


/** Indique um amigo (dentro de 🎟️ Cupons). */
async function referralAdmin() {
  const d = await api('/api/admin/referrals');
  const box = $('#ref-admin');
  if (!box) return;
  const st = d.settings;
  const reais = c => (c / 100).toFixed(2).replace('.', ',');
  const ST = { pendente: ['yellow', 'Esperando 1ª corrida'], premiada: ['green', 'Premiada'], cancelada: ['gray', 'Cancelada'] };
  box.innerHTML = `
    <h3>🤝 Indique um amigo ${st.referral_enabled === '0' ? '<span class="pill gray">pausado</span>' : '<span class="pill green">ativo</span>'}</h3>
    <p class="muted small">Cada cliente tem um código pessoal (Perfil → Indique um amigo). O amigo digita o código em Perfil → Cupons:
      fica registrado quem indicou quem. Quando o amigo <b>conclui a primeira corrida</b>, quem indicou ganha um cupom de
      <b>corrida grátis até R$ ${reais(st.referral_reward_cents)}</b>. Só vale para conta nova (sem corrida), não aceita o próprio
      código nem o mesmo telefone, e cada pessoa só pode ser indicada uma vez.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin:10px 0">
      <div><b>${d.totals.pendente}</b><div class="muted small">esperando 1ª corrida</div></div>
      <div><b>${d.totals.premiada}</b><div class="muted small">premiadas</div></div>
      <div><b>${d.totals.cancelada}</b><div class="muted small">canceladas</div></div>
    </div>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      <div class="field" style="flex:1;min-width:140px"><label>Prêmio de quem indica (corrida grátis até R$)</label>
        <input class="input" id="ref-reward" inputmode="decimal" value="${reais(st.referral_reward_cents)}"></div>
      <div class="field" style="flex:1;min-width:140px"><label>Desconto do amigo na 1ª corrida (R$, 0 = nenhum)</label>
        <input class="input" id="ref-friend" inputmode="decimal" value="${reais(st.referral_friend_cents)}"></div>
      <div class="field" style="flex:1;min-width:140px"><label>Prêmios por pessoa por mês</label>
        <input class="input" id="ref-max" type="number" min="0" value="${st.referral_max_month}"></div>
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      <button class="btn btn-primary btn-sm" type="button" id="ref-save" style="width:auto">Salvar</button>
      <button class="btn btn-outline btn-sm" type="button" id="ref-toggle" style="width:auto">${st.referral_enabled === '0' ? 'Ativar programa' : 'Pausar programa'}</button>
    </div>
    <h4 class="mt">Indicações (a prova de quem indicou quem)</h4>
    ${d.referrals.length ? `<table class="tbl"><thead><tr><th>Quando</th><th>Quem indicou</th><th>Amigo</th><th>Situação</th><th>Prêmio</th><th></th></tr></thead><tbody>
      ${d.referrals.map(r => `<tr>
        <td data-l="Quando" class="small">${fmt.dt(r.created_at)}</td>
        <td data-l="Quem indicou" class="small">${escapeHtml(r.referrer_name || '')}<br><span class="muted">${escapeHtml(r.referrer_phone || '')} · ${escapeHtml(r.code)}</span></td>
        <td data-l="Amigo" class="small">${escapeHtml(r.friend_name || '')}<br><span class="muted">${escapeHtml(r.friend_phone || '')} · conta de ${fmt.dt(r.friend_created_at)}</span></td>
        <td data-l="Situação"><span class="pill ${ST[r.status][0]}">${ST[r.status][1]}</span>${r.cancel_reason ? `<div class="muted small">${escapeHtml(r.cancel_reason)}</div>` : ''}</td>
        <td data-l="Prêmio" class="small">${r.reward_code ? `${escapeHtml(r.reward_code)}${r.reward_used ? ' · usado' : ''}<br><span class="muted">1ª corrida do amigo: ${escapeHtml((r.reward_ride_id || '').slice(-6))}</span>` : '—'}</td>
        <td>${r.status !== 'cancelada' ? `<button class="btn btn-outline btn-sm" data-ref-cancel="${r.id}">Cancelar</button>` : ''}</td>
      </tr>`).join('')}</tbody></table>` : '<p class="muted small">Ninguém usou um código de indicação ainda.</p>'}`;
  const cents = v => Math.round(Number(String(v).replace(/\./g, '').replace(',', '.')) * 100);
  $('#ref-save').onclick = () => withLoading($('#ref-save'), async () => {
    await api('/api/admin/referrals/settings', { method: 'PUT', body: {
      referral_reward_cents: cents($('#ref-reward').value), referral_friend_cents: cents($('#ref-friend').value),
      referral_max_month: Number($('#ref-max').value),
    } });
    referralAdmin();
  }, { okMsg: 'Salvo.' }).catch(() => { });
  $('#ref-toggle').onclick = () => withLoading($('#ref-toggle'), async () => {
    await api('/api/admin/referrals/settings', { method: 'PUT', body: { referral_enabled: st.referral_enabled === '0' } });
    referralAdmin();
  }).catch(() => { });
  $$('[data-ref-cancel]').forEach(b => b.onclick = async () => {
    const reason = await askText('Cancelar indicação', 'Motivo (ex.: mesma pessoa, fraude)');
    if (reason === null || reason === undefined) return;
    await withLoading(b, async () => {
      await api(`/api/admin/referrals/${b.dataset.refCancel}/cancel`, { method: 'POST', body: { reason } });
      referralAdmin();
    }, { okMsg: 'Indicação cancelada (cupons dela desativados).' }).catch(() => { });
  });
}


/** Últimas chamadas aos mototaxistas pelo WhatsApp, com o motivo das falhas. */
async function waDriverCalls() {
  const box = $('#wa-calls');
  if (!box) return;
  const { calls, failed, stats } = await api('/api/admin/whatsapp/driver-calls');
  const ST = { enviada: ['green', 'enviada'], aceita: ['green', 'aceitou'], tarde: ['gray', 'chegou tarde'], falhou: ['red', 'não chegou'] };
  const warn = failed.length ? `<div class="testbar" style="margin:8px 0">⚠️ Nas últimas 24 h, ${stats.falhas} chamada(s) não chegaram.
    Motivo mais comum: <b>${escapeHtml(failed[0].error || '—')}</b>.
    ${/template|modelo|Template/i.test(failed[0].error || '') ? '<br>O <b>modelo</b> da Meta não está aprovado ou o nome/idioma não confere: só recebe quem mandou mensagem para a VAIRO nas últimas 24 h.' : ''}</div>` : '';
  box.innerHTML = `<h4>Últimas chamadas</h4>${warn}
    ${calls.length ? `<table class="tbl"><thead><tr><th>Quando</th><th>Mototaxista</th><th>Distância</th><th>Como</th><th>Resultado</th></tr></thead><tbody>
    ${calls.map(c => `<tr>
      <td data-l="Quando" class="small">${fmt.dt(c.sent_at)}<br><span class="muted">${escapeHtml((c.origin_text || '').slice(0, 40))}</span></td>
      <td data-l="Mototaxista" class="small">${escapeHtml(c.driver_name || '')}</td>
      <td data-l="Distância" class="small">${c.dist_m != null ? (c.dist_m / 1000).toFixed(1) + ' km' : '—'}</td>
      <td data-l="Como" class="small">${c.via === 'modelo' ? 'modelo (fora das 24 h)' : c.via === 'botao' ? 'mensagem com botão' : '—'}</td>
      <td data-l="Resultado" class="small"><span class="pill ${(ST[c.status] || ['gray'])[0]}">${(ST[c.status] || [0, c.status])[1]}</span>
        ${c.error ? `<div class="muted">${escapeHtml(c.error)}</div>` : ''}</td>
    </tr>`).join('')}</tbody></table>` : '<p class="muted small">Nenhuma chamada pelo WhatsApp ainda.</p>'}`;
}


/** Diagnóstico: cada mototaxista recebe ou não a chamada pelo WhatsApp, e por quê. */
async function waDriverDiag() {
  const box = $('#wa-diag');
  if (!box) return;
  const { drivers, template, radius_km } = await api('/api/admin/whatsapp/driver-diagnostics');
  const ST = { recebe: ['green', '✅ recebe'], so_modelo: ['yellow', '⚠️ só se o modelo estiver aprovado'], nao_recebe: ['red', '⛔ não recebe'] };
  const n = k => drivers.filter(d => d.status === k).length;
  box.innerHTML = `<h4>🔎 Diagnóstico dos mototaxistas</h4>
    <p class="muted small">Para uma corrida na cidade-sede agora (raio de ${escapeHtml(String(radius_km))} km, modelo "${escapeHtml(template || '—')}").
      <b>${n('recebe')}</b> recebem com botão · <b>${n('so_modelo')}</b> dependem do modelo aprovado na Meta · <b>${n('nao_recebe')}</b> não recebem.
      Use <b>Testar chamada</b> para ver na hora a resposta da Meta.</p>
    ${drivers.length ? `<table class="tbl"><thead><tr><th>Mototaxista</th><th>Situação</th><th>Como chega</th><th>Última chamada</th><th></th></tr></thead><tbody>
    ${drivers.map(d => `<tr>
      <td data-l="Mototaxista" class="small"><b>${escapeHtml(d.name || '')}</b><br><span class="muted">${escapeHtml(d.phone || 'sem telefone')}${d.dist_km != null ? ` · ${d.dist_km} km` : ''}${d.online ? ' · online' : ''}</span></td>
      <td data-l="Situação" class="small"><span class="pill ${ST[d.status][0]}">${ST[d.status][1]}</span>
        ${[...d.problems, ...d.notes].map(x => `<div class="muted">• ${escapeHtml(x)}</div>`).join('')}</td>
      <td data-l="Como chega" class="small">${escapeHtml(d.via)}</td>
      <td data-l="Última chamada" class="small">${d.last_call ? `${fmt.dt(d.last_call.sent_at)} · ${escapeHtml(d.last_call.status)}${d.last_call.error ? `<div class="muted">${escapeHtml(d.last_call.error)}</div>` : ''}` : '—'}</td>
      <td><button class="btn btn-outline btn-sm" data-wa-test="${d.driver_id}" ${d.phone ? '' : 'disabled'}>Testar chamada</button></td>
    </tr>`).join('')}</tbody></table>` : '<p class="muted small">Nenhum mototaxista aprovado.</p>'}`;
  $$('[data-wa-test]').forEach(b => b.onclick = () => withLoading(b, async () => {
    const r = await api(`/api/admin/whatsapp/test-driver-call/${b.dataset.waTest}`, { method: 'POST' });
    const how = r.via === 'botao' ? 'mensagem com botão' : 'modelo';
    await confirmModal(r.ok ? '✅ A Meta aceitou a chamada de teste' : '⛔ A Meta recusou a chamada de teste',
      r.ok ? `Enviada por ${how} para +${r.phone}. Peça ao mototaxista para confirmar se chegou e tocar em "Aceitar corrida".`
        : `Por ${how} para +${r.phone}. Motivo da Meta: ${r.error || 'desconhecido'}`, 'Ok');
    waDriverDiag(); waDriverCalls();
  }).catch(() => { }));
}

/* ============ instalações e cadastros (funil anônimo) ============ */
async function secInstalls(days = 30) {
  const f = await api(`/api/admin/install-funnel?days=${days}`);
  const t = f.totals || {};
  const n = k => t[k] || 0;
  const PLAT = { iphone: '🍎 iPhone', ipad: '🍎 iPad', android: '🤖 Android', computador: '💻 Computador', outro: 'Outro' };
  const BROW = { safari: 'Safari', chrome: 'Chrome', samsung: 'Samsung', firefox: 'Firefox', edge: 'Edge', app_embutido: 'Dentro de app (Instagram/WhatsApp…)', outro: 'Outro' };
  const split = (ev, kind) => {
    const o = (kind === 'p' ? f.by_platform : f.by_browser)[ev] || {};
    const names = kind === 'p' ? PLAT : BROW;
    const parts = Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${names[k] || escapeHtml(k)}: <b>${v}</b>`);
    return parts.length ? parts.join(' · ') : '—';
  };
  const signupOk = n('cadastro_ok_passageiro') + n('cadastro_ok_motorista');
  const steps = [
    ['baixar_visita', 'Abriram a página de baixar'],
    ['instalar_toque', 'Tocaram em “Instalar o app”'],
    ['guia_iphone', 'Viram o passo a passo do iPhone'],
    ['convite_aceito', 'Aceitaram instalar (Android)'],
    ['instalado', 'Instalação confirmada (Android)'],
    ['app_aberto', 'Abriram pelo ícone (aparelhos/dia)'],
    ['cadastro_tela', 'Abriram o formulário de cadastro'],
  ];
  const ERR = {
    senha_curta: 'Senha com menos de 8 caracteres', email_invalido: 'E-mail inválido', cpf_invalido: 'CPF inválido',
    termos: 'Não marcou os Termos', email_existente: 'E-mail já cadastrado', foto: 'Foto recusada',
    limite: 'Muitas tentativas', campos: 'Campo obrigatório vazio', outro: 'Outro erro',
  };
  const errs = Object.keys(t).filter(k => k.startsWith('cadastro_erro_')).map(k => [k.slice(14), t[k]]).sort((a, b) => b[1] - a[1]);
  const acc = f.accounts || {};
  main().innerHTML = `
    <h2 class="mb">📲 Instalações e cadastros</h2>
    <div class="card">
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">
        <div><b>${acc.passenger?.total ?? 0}</b><div class="muted small">passageiros com conta (${acc.passenger?.recent ?? 0} nos últimos ${f.days} dias)</div></div>
        <div><b>${acc.driver?.total ?? 0}</b><div class="muted small">mototaxistas com conta (${acc.driver?.recent ?? 0} nos últimos ${f.days} dias)</div></div>
        <div><b>${f.approved_drivers ?? '—'}</b><div class="muted small">mototaxistas aprovados</div></div>
      </div>
      <div class="mt" style="display:flex;gap:6px;flex-wrap:wrap">
        ${[7, 30, 90].map(d => `<button class="btn ${d === f.days ? 'btn-primary' : 'btn-outline'}" style="width:auto" type="button" data-days="${d}">${d} dias</button>`).join('')}
      </div>
    </div>
    <div class="card">
      <h3>Funil dos últimos ${f.days} dias</h3>
      ${f.first_day ? `<p class="muted small">Contagem começou em ${escapeHtml(f.first_day.split('-').reverse().join('/'))}. Cada aparelho conta no máximo 1 vez por dia em cada etapa. Anônimo: não identifica ninguém.</p>`
        : '<p class="muted small">Ainda não há dados: a contagem começa agora, com esta versão no ar.</p>'}
      <div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Etapa</th><th>Total</th><th>Por aparelho</th></tr></thead><tbody>
        ${steps.map(([k, label]) => `<tr><td>${label}</td><td><b>${n(k)}</b></td><td class="small">${split(k, 'p')}</td></tr>`).join('')}
        <tr><td><b>Contas criadas</b></td><td><b>${signupOk}</b></td><td class="small">Passageiros: <b>${n('cadastro_ok_passageiro')}</b> · Mototaxistas: <b>${n('cadastro_ok_motorista')}</b></td></tr>
      </tbody></table></div>
      <p class="muted small mt">No iPhone o navegador não avisa quando instala: a instalação aparece em “Abriram pelo ícone”.</p>
    </div>
    <div class="card">
      <h3>Navegador de quem abriu a página de baixar</h3>
      <p class="small">${split('baixar_visita', 'b')}</p>
      <p class="muted small">“Dentro de app” é quem abriu o link pelo Instagram, WhatsApp etc. Lá não dá para instalar: a página ensina a abrir no navegador.</p>
    </div>
    <div class="card">
      <h3>Por que o cadastro deu erro</h3>
      ${errs.length ? `<div style="overflow-x:auto"><table class="tbl"><tbody>
        ${errs.map(([k, v]) => `<tr><td>${ERR[k] || escapeHtml(k)}</td><td><b>${v}</b></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted small">Nenhum erro de cadastro no período.</p>'}
    </div>`;
  $$('[data-days]', main()).forEach(b => { b.onclick = () => secInstalls(Number(b.dataset.days)); });
}
