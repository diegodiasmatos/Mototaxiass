/* VAIRO Empresas — área de quem envia (remetente/empresa). */
(async () => {
  const me = await empBoot('index');
  const pickupF = empAddressField($('#pickup-addr'), { label: 'Endereço de retirada', placeholder: 'Rua e número' });
  const dropoffF = empAddressField($('#dropoff-addr'), { label: 'Endereço de entrega', placeholder: 'Rua e número' });

  $('#cat-opts').innerHTML = Object.entries(me.categories).map(([k, v], i) =>
    `<label><input type="radio" name="cat" value="${k}" ${i === 0 ? 'checked' : ''}> ${escapeHtml(v)}</label>`).join('');
  $('#care-opts').innerHTML = Object.entries(me.care).map(([k, v], i) =>
    `<label><input type="radio" name="care" value="${k}" ${i === 0 ? 'checked' : ''}> ${escapeHtml(v)}</label>`).join('');
  $('#prohibited').innerHTML = me.prohibited.map(p => `<li>${escapeHtml(p)}</li>`).join('');
  const L = me.limits;
  $('#limits').textContent = `Até ${empKg(L.max_weight_g)}, maior lado até ${L.max_side_cm} cm e soma dos lados até ${L.max_sum_cm} cm (cabe no baú). `
    + `Valor declarado até ${fmt.money(L.max_declared_cents)}.`;
  document.querySelectorAll('input[name="care"]').forEach(r => r.onchange = () => {
    $('#care-notes-wrap').hidden = $('input[name="care"]:checked').value !== 'outro';
  });

  const num = v => Number(String(v || '').replace(/\./g, '').replace(',', '.'));
  let idem = empIdem();   // um pedido = uma chave; só troca depois de criar

  function body() {
    const pickup = pickupF.get(), dropoff = dropoffF.get();
    if (!pickup) throw new Error('Escolha o endereço de retirada na lista.');
    if (!dropoff) throw new Error('Escolha o endereço de entrega na lista.');
    return {
      idempotency_key: idem,
      accept_policy: $('#i-policy').checked,
      sender: { name: $('#s-name').value, doc: $('#s-doc').value, phone: $('#s-phone').value },
      pickup: { ...pickup, complement: $('#p-comp').value, reference: $('#p-ref').value },
      recipient: { name: $('#r-name').value, phone: $('#r-phone').value },
      dropoff: { ...dropoff, complement: $('#d-comp').value, reference: $('#d-ref').value },
      item: {
        category: $('input[name="cat"]:checked').value,
        description: $('#i-desc').value,
        weight_g: Math.round(num($('#i-kg').value) * 1000),
        dims_cm: [num($('#i-l').value), num($('#i-w').value), num($('#i-h').value)].map(Math.round),
        declared_cents: Math.round(num($('#i-val').value || '0') * 100),
        care: $('input[name="care"]:checked').value,
        care_notes: $('#i-care-notes').value,
        needs_refrigeration: $('#i-cold').value === '1',
        notes: $('#i-notes').value,
      },
    };
  }

  $('#btn-quote').onclick = () => withLoading($('#btn-quote'), async () => {
    const b = body();
    const q = await api('/api/emp/quote', { method: 'POST', body: { pickup: b.pickup, dropoff: b.dropoff } });
    $('#quote-out').innerHTML = `Distância ${fmt.dist(q.distance_m)} · valor <b>${fmt.money(q.price_cents)}</b>
      <span class="muted small">· cobrança desativada nesta fase de testes</span>`;
  }).catch(() => { });

  $('#btn-create').onclick = () => withLoading($('#btn-create'), async () => {
    const b = body();
    const f = $('#i-photo').files[0];
    if (f) b.photo = await empPhoto(f);
    const r = await api('/api/emp/deliveries', { method: 'POST', body: b });
    idem = empIdem();
    if (r.codes_once) showCodes(r);
    else toast('Esse pedido já tinha sido recebido.', 'ok');
    $('#new-card').querySelectorAll('input:not([type=radio]):not([type=checkbox]), textarea').forEach(i => { i.value = ''; });
    $('#i-policy').checked = false;
    loadList();
  }).catch(() => { });

  /** Os dois códigos aparecem UMA vez. */
  function showCodes(r) {
    const c = r.codes_once, d = r.delivery;
    const track = location.origin + d.track_url;
    const m = openModal(`
      <h3>Entrega pedida ✅</h3>
      <p class="muted small">Anote ou compartilhe agora: por segurança, os códigos <b>não aparecem de novo</b>.</p>
      <div class="emp-codes">
        <div class="emp-code pickup"><div class="lbl">Código de RETIRADA</div><div class="num">${c.pickup}</div>
          <div class="who">Fica com você. Informe ao motociclista quando ele chegar para retirar.</div></div>
        <div class="emp-code delivery"><div class="lbl">Código de ENTREGA</div><div class="num">${c.delivery}</div>
          <div class="who">Envie só para <b>${escapeHtml(d.recipient.name)}</b>. O motociclista pede este código no destino.</div></div>
      </div>
      <p class="muted small">Válidos até ${fmt.dt(c.expires_at)}.</p>
      <button class="btn btn-navy" type="button" data-share>Enviar código e acompanhamento para quem recebe</button>
      <button class="btn btn-primary mt" type="button" data-ok>Já anotei</button>`);
    m.querySelector('[data-share]').onclick = async () => {
      const text = `Olá, ${d.recipient.name.split(' ')[0]}! Uma encomenda está a caminho pela VAIRO.\n`
        + `Código para receber: ${c.delivery} (informe ao motociclista na entrega).\nAcompanhe: ${track}`;
      try {
        if (navigator.share) await navigator.share({ text });
        else { await navigator.clipboard.writeText(text); toast('Mensagem copiada. Cole no WhatsApp de quem recebe.', 'ok'); }
      } catch { /* cancelado */ }
    };
    m.querySelector('[data-ok]').onclick = () => m.close();
  }

  async function loadList() {
    const { deliveries } = await api('/api/emp/deliveries');
    if (!deliveries.length) { $('#my-list').innerHTML = '<p class="muted small">Nenhuma entrega ainda.</p>'; return; }
    $('#my-list').innerHTML = deliveries.map(d => `
      <div class="list-item" style="cursor:pointer" data-id="${d.id}">
        <span style="font-size:1.2rem">📦</span>
        <div class="li-main"><div class="li-title">${escapeHtml(d.recipient.name)} · ${escapeHtml(d.category_label)}</div>
          <div class="li-sub">${fmt.dt(d.created_at)} · ${fmt.money(d.price_cents)} · ${escapeHtml(d.id)}</div></div>
        ${empStatus(d)}
      </div>`).join('');
    $('#my-list').querySelectorAll('[data-id]').forEach(el => el.onclick = () => openDetail(deliveries.find(x => x.id === el.dataset.id)));
  }

  function openDetail(d) {
    const can = {
      cancel: ['aguardando_motorista', 'motorista_a_caminho', 'no_local_retirada'].includes(d.status),
      regen: d.codes.can_regenerate_pickup,
      back: d.status === 'em_devolucao',
    };
    const m = openModal(`
      <h3>Entrega ${escapeHtml(d.id)}</h3>
      <p>${empStatus(d)}</p>
      <dl class="emp-kv mt">
        <dt>Retirada</dt><dd>${escapeHtml(d.pickup.text)}</dd>
        <dt>Entrega</dt><dd>${escapeHtml(d.dropoff.text)}</dd>
        <dt>Quem recebe</dt><dd>${escapeHtml(d.recipient.name)} · ${escapeHtml(d.recipient.phone)}</dd>
        <dt>Encomenda</dt><dd>${escapeHtml(d.category_label)} · ${escapeHtml(d.description)} · ${empKg(d.weight_g)}${d.fragile ? ' · ⚠️ ' + escapeHtml(d.care_label) : ''}</dd>
        <dt>Valor</dt><dd>${fmt.money(d.price_cents)} <span class="muted small">(cobrança desativada no teste)</span></dd>
        ${d.driver ? `<dt>Motociclista</dt><dd>${escapeHtml(d.driver.name)} · ${escapeHtml(d.driver.moto || '')} ${escapeHtml(d.driver.plate || '')}${d.driver.phone ? ' · ' + escapeHtml(d.driver.phone) : ''}</dd>` : ''}
        <dt>Códigos</dt><dd>•••••• (mostrados só na criação)</dd>
      </dl>
      <div class="emp-section-title">Andamento</div>
      ${empTimeline(d.timeline)}
      <div class="mt" style="display:grid;gap:8px">
        <button class="btn btn-navy btn-sm" type="button" data-track>Copiar link de acompanhamento</button>
        ${can.regen ? '<button class="btn btn-navy btn-sm" type="button" data-regen>Gerar novo código de retirada</button>' : ''}
        ${can.back ? '<button class="btn btn-primary btn-sm" type="button" data-back>Recebi a encomenda de volta</button>' : ''}
        <button class="btn btn-outline btn-sm" type="button" data-issue>Informar um problema</button>
        ${can.cancel ? '<button class="btn btn-danger btn-sm" type="button" data-cancel>Cancelar entrega</button>' : ''}
      </div>`);
    m.querySelector('[data-track]').onclick = async () => {
      try { await navigator.clipboard.writeText(location.origin + d.track_url); toast('Link copiado.', 'ok'); }
      catch { toast(location.origin + d.track_url); }
    };
    m.querySelector('[data-regen]')?.addEventListener('click', e => withLoading(e.currentTarget, async () => {
      const r = await api(`/api/emp/deliveries/${d.id}/pickup-code`, { method: 'POST' });
      m.close();
      openModal(`<h3>Novo código de retirada</h3>
        <div class="emp-code pickup"><div class="num">${r.pickup_code_once}</div><div class="who">O anterior não vale mais. Válido até ${fmt.dt(r.expires_at)}.</div></div>`);
    }).catch(() => { }));
    m.querySelector('[data-back]')?.addEventListener('click', e => withLoading(e.currentTarget, async () => {
      await api(`/api/emp/deliveries/${d.id}/return-received`, { method: 'POST' });
      m.close(); loadList();
    }, { okMsg: 'Devolução confirmada.' }).catch(() => { }));
    m.querySelector('[data-cancel]')?.addEventListener('click', async e => {
      if (!await confirmModal('Cancelar entrega?', 'Só é possível antes da retirada.', 'Cancelar entrega', true)) return;
      await withLoading(e.currentTarget, async () => {
        await api(`/api/emp/deliveries/${d.id}/cancel`, { method: 'POST', body: {} });
        m.close(); loadList();
      }, { okMsg: 'Entrega cancelada.' }).catch(() => { });
    });
    m.querySelector('[data-issue]').onclick = () => {
      m.close();
      const im = openModal(`<h3>Informar um problema</h3>
        <div class="field"><label>O que aconteceu?</label><select class="input" data-k>
          ${Object.entries(EMP.me.sender_issues).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join('')}</select></div>
        <div class="field"><label>Detalhes</label><textarea class="input" data-t rows="3" maxlength="1000"></textarea></div>
        <button class="btn btn-primary" type="button" data-send>Enviar à central</button>`);
      im.querySelector('[data-send]').onclick = e => withLoading(e.currentTarget, async () => {
        await api(`/api/emp/deliveries/${d.id}/issue`, { method: 'POST',
          body: { kind: im.querySelector('[data-k]').value, description: im.querySelector('[data-t]').value } });
        im.close();
      }, { okMsg: 'Recebemos. A central vai analisar.' }).catch(() => { });
    };
  }

  loadList();
  setInterval(() => { if (document.visibilityState === 'visible') loadList().catch(() => { }); }, 20000);
})();
