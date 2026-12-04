/* VAIRO Empresas — central do módulo (só administradores). */
(async () => {
  await empBoot('admin');
  const SETTINGS = [
    ['emp_base_cents', 'Tarifa base (centavos)'], ['emp_per_km_cents', 'Por km (centavos)'],
    ['emp_max_weight_g', 'Peso máximo (gramas)'], ['emp_max_side_cm', 'Maior lado (cm)'],
    ['emp_max_sum_cm', 'Soma dos lados (cm)'], ['emp_max_declared_cents', 'Valor declarado máximo (centavos)'],
    ['emp_code_ttl_h', 'Validade dos códigos (horas)'], ['emp_max_attempts', 'Erros de código antes da espera'],
    ['emp_lock_min', 'Espera depois dos erros (min)'],
  ];

  async function overview() {
    const o = await api('/api/emp/admin/overview');
    const on = o.settings.emp_enabled === '1';
    const c = Object.fromEntries(o.counts.map(x => [x.status, x.c]));
    $('#state').innerHTML = `
      <p>${on ? '<span class="pill green">LIBERADO PARA TODOS</span>' : '<span class="pill yellow">DESLIGADO — só central e contas de teste</span>'}
        · ocorrências abertas: <b>${o.open_issues}</b></p>
      <p class="muted small">Entregas: ${Object.entries(c).map(([k, v]) => `${escapeHtml(k)} ${v}`).join(' · ') || 'nenhuma'}</p>
      <p class="muted small">Cobrança real: <b>desativada</b> nesta fase.</p>
      ${on ? '<button class="btn btn-danger btn-sm mt" type="button" id="turn-off">Desligar para todos</button>'
        : '<button class="btn btn-outline btn-sm mt" type="button" id="turn-on">Liberar para todos…</button>'}`;
    $('#turn-on')?.addEventListener('click', async () => {
      const m = openModal(`<h3>Liberar o VAIRO Empresas para todos?</h3>
        <p class="muted">Passageiros e motociclistas passam a ver e usar o módulo. Faça só depois de terminar os testes.</p>
        <div class="field"><label>Digite LIBERAR para confirmar</label><input class="input" data-c></div>
        <button class="btn btn-danger" type="button" data-go>Liberar</button>`);
      m.querySelector('[data-go]').onclick = e => withLoading(e.currentTarget, async () => {
        await api('/api/emp/admin/settings', { method: 'PUT', body: { emp_enabled: '1', confirm: m.querySelector('[data-c]').value.trim() } });
        m.close(); overview();
      }, { okMsg: 'Módulo liberado.' }).catch(() => { });
    });
    $('#turn-off')?.addEventListener('click', e => withLoading(e.currentTarget, async () => {
      await api('/api/emp/admin/settings', { method: 'PUT', body: { emp_enabled: '0' } });
      overview();
    }, { okMsg: 'Módulo desligado.' }).catch(() => { }));

    $('#testers').innerHTML = o.testers.length ? o.testers.map(t => `
      <div class="list-item"><div class="li-main"><div class="li-title">${escapeHtml(t.name)}</div>
        <div class="li-sub">${escapeHtml(t.email)} · ${t.role === 'driver' ? 'motociclista' : 'remetente'}</div></div>
        <button class="btn btn-outline btn-sm" type="button" data-rm="${t.user_id}">Remover</button></div>`).join('')
      : '<p class="muted small">Nenhuma conta de teste.</p>';
    $('#testers').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => withLoading(b, async () => {
      await api('/api/emp/admin/testers/' + b.dataset.rm, { method: 'DELETE' }); overview();
    }).catch(() => { }));

    $('#settings').innerHTML = `<div class="emp-row">${SETTINGS.map(([k, l]) => `
      <div class="field"><label>${l}</label><input class="input" data-s="${k}" inputmode="numeric" value="${escapeHtml(o.settings[k])}"></div>`).join('')}
      <div class="field"><label>Estrutura para refrigerados</label><select class="input" data-s="emp_cold_chain">
        <option value="0" ${o.settings.emp_cold_chain === '0' ? 'selected' : ''}>Não (recusar)</option>
        <option value="1" ${o.settings.emp_cold_chain === '1' ? 'selected' : ''}>Sim</option></select></div></div>
      <button class="btn btn-primary" type="button" id="s-save">Salvar regras</button>`;
    $('#s-save').onclick = e => withLoading(e.currentTarget, async () => {
      const body = {};
      $$('#settings [data-s]').forEach(i => { body[i.dataset.s] = i.value; });
      await api('/api/emp/admin/settings', { method: 'PUT', body });
    }, { okMsg: 'Regras salvas.' }).catch(() => { });
  }

  $('#t-add').onclick = e => withLoading(e.currentTarget, async () => {
    await api('/api/emp/admin/testers', { method: 'POST', body: { email: $('#t-email').value.trim() } });
    $('#t-email').value = ''; overview();
  }, { okMsg: 'Conta de teste adicionada.' }).catch(() => { });

  let timer = null;
  async function list() {
    const q = $('#q').value.trim(), st = $('#st').value;
    const { deliveries } = await api(`/api/emp/admin/deliveries?q=${encodeURIComponent(q)}&status=${encodeURIComponent(st)}`);
    $('#list').innerHTML = deliveries.length ? deliveries.map(d => `
      <div class="list-item" style="cursor:pointer" data-id="${d.id}">
        <span style="font-size:1.1rem">${d.fragile ? '⚠️' : '📦'}</span>
        <div class="li-main"><div class="li-title">${escapeHtml(d.sender_name)} → ${escapeHtml(d.recipient_name)}</div>
          <div class="li-sub">${escapeHtml(d.id)} · ${fmt.dt(d.created_at)} · ${escapeHtml(d.category_label)}${d.driver_name ? ' · 🏍️ ' + escapeHtml(d.driver_name) : ''}</div></div>
        ${empStatus(d)}</div>`).join('') : '<p class="muted small">Nenhuma entrega encontrada.</p>';
    $('#list').querySelectorAll('[data-id]').forEach(el => el.onclick = () => detail(el.dataset.id));
  }
  $('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(list, 300); };
  $('#st').onchange = list;

  async function detail(idv) {
    const { delivery: d } = await api('/api/emp/admin/deliveries/' + idv);
    const before = ['aguardando_motorista', 'motorista_a_caminho', 'no_local_retirada'].includes(d.status);
    const m = openModal(`
      <h3>Entrega ${escapeHtml(d.id)}</h3><p>${empStatus(d)}</p>
      <dl class="emp-kv mt">
        <dt>Remetente</dt><dd>${escapeHtml(d.sender.name)} · ${escapeHtml(d.sender.doc)} · ${escapeHtml(d.sender.phone)}
          <button class="btn btn-outline btn-sm" type="button" data-block="${d.sender_id}" style="width:auto;padding:2px 8px">Bloquear</button></dd>
        <dt>Retirada</dt><dd>${escapeHtml(d.pickup.text)}</dd>
        <dt>Destinatário</dt><dd>${escapeHtml(d.recipient.name)} · ${escapeHtml(d.recipient.phone)}</dd>
        <dt>Entrega</dt><dd>${escapeHtml(d.dropoff.text)}</dd>
        <dt>Encomenda</dt><dd>${escapeHtml(d.category_label)} · ${escapeHtml(d.description)} · ${empKg(d.weight_g)} · ${d.dims_cm.join('×')} cm · declarado ${fmt.money(d.declared_cents)}${d.fragile ? ' · ⚠️ ' + escapeHtml(d.care_label) : ''}</dd>
        ${d.driver ? `<dt>Motociclista</dt><dd>${escapeHtml(d.driver.name)} · ${escapeHtml(d.driver.phone || '')} · ${escapeHtml(d.driver.moto || '')} ${escapeHtml(d.driver.plate || '')}
          <button class="btn btn-outline btn-sm" type="button" data-block="${d.driver_id}" style="width:auto;padding:2px 8px">Bloquear</button></dd>` : ''}
        <dt>Tentativas de código</dt><dd>retirada ${d.attempts.pickup}${d.attempts.pickup_locked_until > Date.now() ? ' (em espera)' : ''} · entrega ${d.attempts.delivery}${d.attempts.delivery_locked_until > Date.now() ? ' (em espera)' : ''}</dd>
        ${d.checklist ? `<dt>Conferência</dt><dd>fechada ${d.checklist.fechada ? 'sim' : 'não'} · lacre ${d.checklist.lacre_intacto ? 'intacto' : 'não'} · danos ${d.checklist.danos ? 'sim' : 'não'}</dd>` : ''}
      </dl>
      ${d.photos.length ? `<div class="emp-section-title">Fotos</div><div class="emp-thumbs">${d.photos.map(p =>
        `<a href="${p.url}" target="_blank" rel="noopener" title="${escapeHtml(p.stage)}"><img src="${p.url}" alt="Foto da ${escapeHtml(p.stage)}"></a>`).join('')}</div>` : ''}
      ${d.issues.length ? `<div class="emp-section-title">Ocorrências</div>${d.issues.map(i => `<div class="list-item"><div class="li-main">
        <div class="li-title">${escapeHtml(i.kind)} · ${escapeHtml(i.role)}${i.user_name ? ' · ' + escapeHtml(i.user_name) : ''}</div>
        <div class="li-sub">${escapeHtml(i.description || '')} · ${i.status}${i.resolution ? ' — ' + escapeHtml(i.resolution) : ''}</div></div></div>`).join('')}` : ''}
      <div class="emp-section-title">Histórico completo (não pode ser alterado)</div>${empTimeline(d.timeline)}
      <div class="emp-section-title">Ações (ficam na auditoria)</div>
      <div style="display:grid;gap:8px">
        <textarea class="input" data-text rows="2" maxlength="1000" placeholder="Motivo / decisão registrada"></textarea>
        <button class="btn btn-navy btn-sm" type="button" data-note>Registrar anotação</button>
        ${d.status === 'em_analise' ? '<button class="btn btn-primary btn-sm" type="button" data-resolve="retomar">Retomar a entrega</button>' : ''}
        ${['em_analise', 'em_transporte', 'no_destino'].includes(d.status) ? '<button class="btn btn-outline btn-sm" type="button" data-resolve="devolver">Devolver ao remetente</button>' : ''}
        ${!['entregue', 'cancelada', 'devolvida', 'em_devolucao'].includes(d.status) ? '<button class="btn btn-outline btn-sm" type="button" data-code>Gerar novo código de entrega</button>' : ''}
        ${before ? '<button class="btn btn-danger btn-sm" type="button" data-cancel>Cancelar entrega</button>' : ''}
      </div>`);
    const text = () => m.querySelector('[data-text]').value.trim();
    const run = (btn, fn, ok) => withLoading(btn, async () => { await fn(); m.close(); list(); overview(); }, { okMsg: ok }).catch(() => { });
    m.querySelector('[data-note]').onclick = e => run(e.currentTarget, () =>
      api(`/api/emp/admin/deliveries/${d.id}/note`, { method: 'POST', body: { text: text() } }), 'Anotação registrada.');
    m.querySelectorAll('[data-resolve]').forEach(b => b.onclick = () => run(b, () =>
      api(`/api/emp/admin/deliveries/${d.id}/resolve`, { method: 'POST', body: { action: b.dataset.resolve, decision: text() } }), 'Decisão registrada.'));
    m.querySelector('[data-cancel]')?.addEventListener('click', e => run(e.currentTarget, () =>
      api(`/api/emp/admin/deliveries/${d.id}/cancel`, { method: 'POST', body: { reason: text() } }), 'Entrega cancelada.'));
    m.querySelector('[data-code]')?.addEventListener('click', e => withLoading(e.currentTarget, async () => {
      const r = await api(`/api/emp/admin/deliveries/${d.id}/delivery-code`, { method: 'POST', body: { reason: text() } });
      m.close();
      openModal(`<h3>Novo código de entrega</h3><div class="emp-code delivery"><div class="num">${r.delivery_code_once}</div>
        <div class="who">Repasse só ao destinatário. O anterior não vale mais. Válido até ${fmt.dt(r.expires_at)}.</div></div>`);
    }).catch(() => { }));
    m.querySelectorAll('[data-block]').forEach(b => b.onclick = async () => {
      if (!text()) { toast('Escreva o motivo do bloqueio no campo de decisão.', 'err'); return; }
      if (!await confirmModal('Bloquear esta conta?', 'A pessoa sai da conta e não consegue usar a VAIRO até ser desbloqueada.', 'Bloquear', true)) return;
      run(b, () => api(`/api/admin/users/${b.dataset.block}/block`, { method: 'POST', body: { blocked: true, reason: text() } }), 'Conta bloqueada.');
    });
  }

  overview(); list();
})();
