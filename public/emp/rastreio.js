/* Acompanhamento da entrega por link (quem recebe). Sem dados privados do remetente. */
(() => {
  const token = decodeURIComponent(location.hash.slice(1));
  const box = document.getElementById('track');
  const PT = {
    criada: 'Pedido criado', aceita: 'Motociclista encontrado', chegou_retirada: 'Motociclista retirando a encomenda',
    retirada: 'Encomenda retirada', chegou_destino: 'Motociclista chegou ao destino', entregue: 'Entregue',
    cancelada: 'Cancelada', em_analise: 'Em análise pela VAIRO', retomada: 'Entrega retomada',
    em_devolucao: 'Voltando ao remetente', devolvida: 'Devolvida ao remetente', motorista_desistiu: 'Procurando outro motociclista',
  };
  async function load() {
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(token)) { box.innerHTML = '<h2>Link inválido</h2><p class="muted">Confira o link que você recebeu.</p>'; return; }
    try {
      const { delivery: d } = await api('/api/emp/track/' + encodeURIComponent(token));
      box.innerHTML = `
        <h2>Olá, ${escapeHtml(d.recipient_first_name)}!</h2>
        <p class="muted">Encomenda de <b>${escapeHtml(d.sender_name)}</b> (${escapeHtml(d.category_label)}) para ${escapeHtml(d.dropoff_text)}.</p>
        <p class="mt"><span class="pill ${d.status === 'entregue' ? 'green' : 'blue'}">${escapeHtml(d.status_label)}</span></p>
        ${d.driver ? `<p class="mt">🏍️ <b>${escapeHtml(d.driver.name)}</b> · ${escapeHtml(d.driver.moto || '')} ${escapeHtml(d.driver.plate || '')}</p>` : ''}
        ${['entregue', 'cancelada', 'devolvida'].includes(d.status) ? '' : `<div class="card mt" style="background:var(--card-2)">
          <b>Na entrega:</b> informe ao motociclista o <b>código de entrega</b> que você recebeu de quem enviou.
          Sem o código a entrega não é concluída. Não informe o código antes de receber a encomenda.</div>`}
        <ul class="emp-timeline mt">${d.timeline.map(e => `<li><time>${fmt.dt(e.at)}</time><span>${escapeHtml(PT[e.type] || e.type)}</span></li>`).join('')}</ul>`;
    } catch (e) {
      box.innerHTML = `<h2>Entrega não encontrada</h2><p class="muted">${escapeHtml(e.message)}</p>`;
    }
  }
  load();
  setInterval(() => { if (document.visibilityState === 'visible') load(); }, 15000);
})();
