/* VAIRO Empresas (módulo em teste) — utilitários das telas do módulo.
 * Usa os helpers do app (api, toast, escapeHtml, withLoading, openModal, fmt). */

const EMP = { me: null };

/** Confere o acesso; sem acesso a página nem deveria ter aberto. */
async function empBoot(area) {
  try { EMP.me = await api('/api/emp/me'); }
  catch (e) {
    document.querySelector('main').innerHTML = `<section class="screen"><div class="card">
      <h2>Entre na sua conta</h2><p class="muted">Faça login no app da VAIRO e abra esta página de novo.</p>
      <a class="btn btn-primary mt" href="/">Ir para o app</a></div></section>`;
    throw e;
  }
  const nav = document.querySelector('.emp-nav');
  if (nav) {
    const links = [['index', '/emp', '📦 Enviar'], ['motorista', '/emp/motorista', '🏍️ Motociclista']];
    if (EMP.me.role === 'admin') links.push(['admin', '/emp/admin', '🛠️ Central']);
    nav.innerHTML = links.map(([k, href, label]) =>
      `<a href="${href}" class="${k === area ? 'active' : ''}">${label}</a>`).join('');
  }
  return EMP.me;
}

/** Chave única por pedido (idempotência). */
function empIdem() {
  const a = new Uint8Array(12); crypto.getRandomValues(a);
  return 'emp-' + [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Posição do aparelho (para registrar as etapas). */
function empHere() {
  return new Promise(resolve => {
    if (!navigator.geolocation) { resolve({}); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve({}), { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 });
  });
}

/** Foto do aparelho → JPEG reduzido (até 1280 px) em data URL. */
function empPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('Escolha uma foto.')); return; }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não foi possível ler a foto.')); };
    img.src = url;
  });
}

/**
 * Campo de endereço: digita, busca na base/Google da VAIRO e escolhe.
 * Devolve { get() } com { text, lat, lng } ou null.
 */
function empAddressField(root, { label, placeholder }) {
  let picked = null;
  root.innerHTML = `
    <div class="field"><label>${label}</label>
      <div style="display:flex;gap:6px">
        <input class="input" data-q placeholder="${placeholder}" autocomplete="off">
        <button class="btn btn-navy btn-sm" type="button" data-go style="width:auto">Buscar</button>
      </div>
      <div class="emp-addr-results" data-res></div>
      <div class="emp-addr-picked" data-picked hidden></div>
    </div>`;
  const q = root.querySelector('[data-q]'), res = root.querySelector('[data-res]'), pk = root.querySelector('[data-picked]');
  const search = async () => {
    const text = q.value.trim();
    if (text.length < 3) { toast('Digite pelo menos 3 letras.', 'err'); return; }
    res.innerHTML = '<p class="muted small">Buscando…</p>';
    try {
      const r = await api('/api/geo/search?q=' + encodeURIComponent(text));
      if (!r.results.length) { res.innerHTML = '<p class="muted small">Nada encontrado. Tente com o nome da rua e o número.</p>'; return; }
      res.innerHTML = r.results.slice(0, 6).map((x, i) =>
        `<button type="button" data-i="${i}">${escapeHtml(x.text)}${x.secondary ? ` <span class="muted small">· ${escapeHtml(x.secondary)}</span>` : ''}</button>`).join('');
      res.querySelectorAll('button').forEach(b => b.onclick = async () => {
        let x = r.results[Number(b.dataset.i)];
        try {
          if (x.needs_details && x.place_id) {
            x = (await api(`/api/geo/place?place_id=${encodeURIComponent(x.place_id)}&text=${encodeURIComponent(x.text)}`)).place;
          }
          if (x.in_coverage === false) throw new Error('Esse endereço fica fora da área atendida.');
          picked = { text: x.text, lat: x.lat, lng: x.lng };
          res.innerHTML = '';
          pk.hidden = false; pk.textContent = '✓ ' + x.text;
          q.value = x.text;
        } catch (e) { toast(e.message, 'err'); }
      });
    } catch (e) { res.innerHTML = ''; toast(e.message, 'err'); }
  };
  root.querySelector('[data-go]').onclick = search;
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  q.addEventListener('input', () => { if (picked && q.value !== picked.text) { picked = null; pk.hidden = true; } });
  return { get: () => picked };
}

const EMP_EVENT_PT = {
  criada: 'Solicitação criada', aceita: 'Motociclista encontrado', chegou_retirada: 'Motociclista no local de retirada',
  retirada: 'Encomenda retirada', chegou_destino: 'Motociclista no destino', entregue: 'Entrega concluída',
  cancelada: 'Cancelada', em_analise: 'Em análise pela central', retomada: 'Entrega retomada',
  em_devolucao: 'Voltando ao remetente', devolvida: 'Devolvida ao remetente', motorista_desistiu: 'Motociclista desistiu — procurando outro',
  codigo_retirada_incorreto: 'Código de retirada incorreto', codigo_entrega_incorreto: 'Código de entrega incorreto',
  codigo_retirada_expirado: 'Código de retirada expirado', codigo_entrega_expirado: 'Código de entrega expirado',
  codigo_retirada_novo: 'Novo código de retirada gerado', codigo_entrega_novo: 'Novo código de entrega (central)',
  conferencia_recusada: 'Conferência da embalagem recusada', ocorrencia_motorista: 'Ocorrência do motociclista',
  ocorrencia_remetente: 'Ocorrência do remetente', nota_central: 'Anotação da central', devolucao_no_remetente: 'Motociclista chegou para devolver',
};

function empTimeline(list) {
  if (!list?.length) return '<p class="muted small">Sem registros ainda.</p>';
  return `<ul class="emp-timeline">${list.map(e => `<li class="${/incorreto|expirado|recusada|ocorrencia|analise/.test(e.type) ? 'warn' : ''}">
    <time>${fmt.dt(e.at)}</time><span>${escapeHtml(EMP_EVENT_PT[e.type] || e.type)}${e.actor_role ? ` <span class="muted small">· ${escapeHtml(e.actor_role)}</span>` : ''}${e.details ? ` <span class="muted small">· ${escapeHtml(String(e.details).slice(0, 160))}</span>` : ''}${e.lat != null ? ` <span class="muted small">· 📍 ${e.lat.toFixed(4)}, ${e.lng.toFixed(4)}</span>` : ''}</span></li>`).join('')}</ul>`;
}

const EMP_STATUS_PILL = {
  aguardando_motorista: 'yellow', motorista_a_caminho: 'blue', no_local_retirada: 'blue', em_transporte: 'blue',
  no_destino: 'blue', entregue: 'green', cancelada: 'gray', em_analise: 'red', em_devolucao: 'red', devolvida: 'gray',
};
function empStatus(d) {
  return `<span class="pill ${EMP_STATUS_PILL[d.status] || 'gray'}">${escapeHtml(d.status_label || d.status)}</span>`;
}
function empKg(g) { return (g / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' kg'; }
