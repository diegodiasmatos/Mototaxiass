/* VAIRO Empresas — área do motociclista. */
(async () => {
  await empBoot('motorista');
  const box = $('#drv');
  let busy = false;
  let typing = false;   // conferência/código na tela: não redesenha sozinho

  // posição enquanto a página está aberta (acompanhamento do remetente)
  if (navigator.geolocation) {
    navigator.geolocation.watchPosition(p => {
      api('/api/driver/location', { method: 'POST',
        body: { lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy } }).catch(() => { });
    }, () => { }, { enableHighAccuracy: true, maximumAge: 15000 });
  }

  async function load() {
    if (busy) return;
    let r;
    try { r = await api('/api/emp/driver/offers'); }
    catch (e) { box.innerHTML = `<div class="card"><p>${escapeHtml(e.message)}</p></div>`; return; }
    if (r.active) renderActive(r.active);
    else { typing = false; renderOffers(r.offers, r.online); }
  }

  // ------------------------------------------------ ofertas
  function renderOffers(offers, online) {
    box.innerHTML = `<div class="card"><h2>Entregas disponíveis</h2>
      ${online ? '' : '<p class="testbar">Fique online no app do motorista para receber chamadas de entrega.</p>'}
      ${offers.length ? offers.map(o => `
        <div class="card" style="background:var(--card-2)">
          ${o.fragile_alert ? `<div class="emp-fragile mb"><b>⚠️ ${escapeHtml(o.fragile_alert.title)}</b>${escapeHtml(o.fragile_alert.care)}</div>` : ''}
          <dl class="emp-kv">
            <dt>Retirada</dt><dd>${escapeHtml(o.pickup.text)}${o.pickup.dist_m != null ? ` · a ${fmt.dist(o.pickup.dist_m)}` : ''}</dd>
            <dt>Entrega</dt><dd>${escapeHtml(o.dropoff.text)} · trajeto ${fmt.dist(o.distance_m)}</dd>
            <dt>Encomenda</dt><dd>${escapeHtml(o.category_label)} · ${empKg(o.weight_g)} · ${o.dims_cm.join('×')} cm</dd>
            <dt>Valor declarado</dt><dd>${fmt.money(o.declared_cents)}</dd>
            ${o.notes ? `<dt>Observações</dt><dd>${escapeHtml(o.notes)}</dd>` : ''}
            <dt>Valor da entrega</dt><dd><b>${fmt.money(o.price_cents)}</b> <span class="muted small">(teste, sem cobrança)</span></dd>
          </dl>
          <button class="btn btn-primary mt" type="button" data-accept="${o.id}">Aceitar entrega</button>
        </div>`).join('') : '<p class="muted">Nenhuma entrega aguardando agora.</p>'}
    </div>`;
    box.querySelectorAll('[data-accept]').forEach(b => b.onclick = () => accept(offers.find(o => o.id === b.dataset.accept), b));
  }

  async function accept(o, btn) {
    let ack = false;
    if (o.fragile_alert) {
      ack = await confirmModal(o.fragile_alert.title,
        `${o.fragile_alert.text}\n\nCuidado: ${o.fragile_alert.care}${o.fragile_alert.care_notes ? ' — ' + o.fragile_alert.care_notes : ''}`,
        'Li o alerta e aceito');
      if (!ack) return;
    }
    await withLoading(btn, async () => {
      await api(`/api/emp/driver/${o.id}/accept`, { method: 'POST', body: { fragile_ack: ack, ...(await empHere()) } });
      load();
    }, { okMsg: 'Entrega aceita. Vá até o local de retirada.' }).catch(() => load());
  }

  // ------------------------------------------------ entrega em andamento
  function renderActive(d) {
    typing = ['no_local_retirada', 'no_destino'].includes(d.status);
    const nav = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=two-wheeler`;
    const head = `
      <div class="card">
        <h2>Entrega em andamento</h2><p>${empStatus(d)} <span class="muted small">${escapeHtml(d.id)}</span></p>
        ${d.fragile_alert ? `<div class="emp-fragile mt"><b>⚠️ ${escapeHtml(d.fragile_alert.title)}</b>${escapeHtml(d.fragile_alert.text)}
          <div class="small mt">Cuidado: ${escapeHtml(d.fragile_alert.care)}${d.fragile_alert.care_notes ? ' — ' + escapeHtml(d.fragile_alert.care_notes) : ''}</div></div>` : ''}
        <dl class="emp-kv mt">
          <dt>Retirada</dt><dd>${escapeHtml(d.pickup.text)}${d.pickup.complement ? ' · ' + escapeHtml(d.pickup.complement) : ''}${d.pickup.reference ? ' · ' + escapeHtml(d.pickup.reference) : ''}</dd>
          ${d.sender ? `<dt>Remetente</dt><dd>${escapeHtml(d.sender.name)} · ${escapeHtml(d.sender.phone)}</dd>` : ''}
          <dt>Entrega</dt><dd>${escapeHtml(d.dropoff.text)}${d.dropoff.complement ? ' · ' + escapeHtml(d.dropoff.complement) : ''}${d.dropoff.reference ? ' · ' + escapeHtml(d.dropoff.reference) : ''}</dd>
          ${d.recipient ? `<dt>Destinatário</dt><dd>${escapeHtml(d.recipient.name)} · ${escapeHtml(d.recipient.phone)}</dd>` : ''}
          <dt>Encomenda</dt><dd>${escapeHtml(d.category_label)} · ${empKg(d.weight_g)} · ${d.dims_cm.join('×')} cm${d.description ? ' · ' + escapeHtml(d.description) : ''}</dd>
          ${d.notes ? `<dt>Observações</dt><dd>${escapeHtml(d.notes)}</dd>` : ''}
        </dl>
      </div>`;
    let step = '';
    if (d.status === 'motorista_a_caminho') {
      step = `<div class="card emp-step"><h3>1 · Vá até a retirada</h3>
        <a class="btn btn-navy" target="_blank" rel="noopener" href="${nav(d.pickup.lat, d.pickup.lng)}">Abrir rota no Google Maps</a>
        <button class="btn btn-primary mt" type="button" data-act="arrived-pickup">Cheguei para retirar</button></div>`;
    } else if (d.status === 'no_local_retirada') {
      const Q = [['fechada', 'A embalagem está completamente fechada?', true], ['lacre_intacto', 'O lacre está intacto?', true],
        ['danos', 'O pacote apresenta danos externos?', false], ['compativel', 'Tamanho e peso são compatíveis com a moto?', true],
        ['instrucoes_lidas', 'Leu as instruções especiais de transporte (se houver)?', true]];
      step = `<div class="card emp-step"><h3>2 · Confira a embalagem (sem abrir)</h3>
        <div class="emp-check">${Q.map(([k, q]) => `<div class="q"><span>${q}</span><span class="yn">
          <label><input type="radio" name="ck-${k}" value="1"> Sim</label><label><input type="radio" name="ck-${k}" value="0"> Não</label></span></div>`).join('')}</div>
        <div class="field mt"><label>Foto da embalagem fechada (obrigatória)</label>
          <input class="input" type="file" accept="image/*" capture="environment" multiple data-photos>
          <div class="emp-thumbs" data-thumbs></div></div>
        <div class="field"><label>Código de RETIRADA (o remetente informa)</label>
          <input class="input emp-code-input" inputmode="numeric" maxlength="6" data-code placeholder="••••••"></div>
        ${d.pickup_locked_until ? `<p class="testbar">Muitos códigos errados. Aguarde até ${fmt.time(d.pickup_locked_until)}.</p>` : ''}
        <button class="btn btn-primary" type="button" data-act="pickup">Confirmar retirada</button></div>`;
    } else if (d.status === 'em_transporte') {
      step = `<div class="card emp-step"><h3>3 · Leve até o destino</h3>
        <a class="btn btn-navy" target="_blank" rel="noopener" href="${nav(d.dropoff.lat, d.dropoff.lng)}">Abrir rota no Google Maps</a>
        <button class="btn btn-primary mt" type="button" data-act="arrived-dropoff">Cheguei ao destino</button></div>`;
    } else if (d.status === 'no_destino') {
      step = `<div class="card emp-step"><h3>4 · Entregue com o código</h3>
        <p class="muted small">Peça o código ao destinatário. Você não tem acesso a ele antes.</p>
        <div class="field"><label>Código de ENTREGA (o destinatário informa)</label>
          <input class="input emp-code-input" inputmode="numeric" maxlength="6" data-code placeholder="••••••"></div>
        <div class="field"><label>Foto da entrega (opcional)</label>
          <input class="input" type="file" accept="image/*" capture="environment" data-photo1></div>
        ${d.delivery_locked_until ? `<p class="testbar">Muitos códigos errados. Aguarde até ${fmt.time(d.delivery_locked_until)}.</p>` : ''}
        <button class="btn btn-primary" type="button" data-act="deliver">Confirmar entrega</button></div>`;
    } else if (d.status === 'em_analise') {
      step = `<div class="card emp-step"><h3>Em análise pela central</h3>
        <p>A encomenda continua sob sua responsabilidade. <b>Não deixe a encomenda em nenhum lugar</b> sem autorização da central.
        Aguarde o contato.</p></div>`;
    } else if (d.status === 'em_devolucao') {
      step = `<div class="card emp-step"><h3>Devolver ao remetente</h3>
        <p>A central decidiu devolver. Leve a encomenda de volta ao endereço de retirada; o remetente confirma o recebimento no app.</p>
        <a class="btn btn-navy" target="_blank" rel="noopener" href="${nav(d.pickup.lat, d.pickup.lng)}">Abrir rota até o remetente</a>
        <button class="btn btn-primary mt" type="button" data-act="return-arrived">Cheguei ao remetente</button></div>`;
    }
    box.innerHTML = head + step + `
      <div class="card"><button class="btn btn-outline" type="button" data-issue>Informar problema</button>
        <div class="emp-section-title">Andamento</div>${empTimeline(d.timeline)}</div>`;

    const photosIn = box.querySelector('[data-photos]');
    let photos = [];
    if (photosIn) photosIn.onchange = async () => {
      photos = [];
      for (const f of [...photosIn.files].slice(0, 4)) { try { photos.push(await empPhoto(f)); } catch (e) { toast(e.message, 'err'); } }
      box.querySelector('[data-thumbs]').innerHTML = photos.map(p => `<img src="${p}" alt="Foto da embalagem">`).join('');
    };

    box.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(d, b.dataset.act, b, () => photos));
    box.querySelector('[data-issue]').onclick = () => issue(d);
  }

  async function act(d, what, btn, getPhotos) {
    busy = true;
    try {
      await withLoading(btn, async () => {
        const body = { ...(await empHere()) };
        if (what === 'pickup') {
          body.checklist = {};
          for (const k of ['fechada', 'lacre_intacto', 'danos', 'compativel', 'instrucoes_lidas']) {
            const v = box.querySelector(`input[name="ck-${k}"]:checked`)?.value;
            if (v === undefined) throw new Error('Responda todas as perguntas da conferência.');
            body.checklist[k] = v === '1';
          }
          body.photos = getPhotos();
          body.code = box.querySelector('[data-code]').value;
        }
        if (what === 'deliver') {
          body.code = box.querySelector('[data-code]').value;
          const f = box.querySelector('[data-photo1]').files[0];
          if (f) body.photo = await empPhoto(f);
        }
        await api(`/api/emp/driver/${d.id}/${what}`, { method: 'POST', body });
      }, { okMsg: { pickup: 'Retirada confirmada.', deliver: 'Entrega concluída! ✅' }[what] });
    } catch { /* o aviso já apareceu */ }
    busy = false;
    load();
  }

  function issue(d) {
    const before = ['motorista_a_caminho', 'no_local_retirada'].includes(d.status);
    const m = openModal(`<h3>Informar problema</h3>
      <div class="field"><label>O que aconteceu?</label><select class="input" data-k>
        ${Object.entries(EMP.me.driver_issues).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join('')}</select></div>
      <div class="field"><label>Detalhes</label><textarea class="input" data-t rows="3" maxlength="1000"></textarea></div>
      ${before ? '<label class="small" style="display:flex;gap:8px"><input type="checkbox" data-give> Não consigo continuar: devolver a entrega para a fila</label>'
        : '<p class="muted small">A encomenda já está com você: a entrega vai para análise da central e continua sob sua responsabilidade.</p>'}
      <button class="btn btn-primary mt" type="button" data-send>Enviar à central</button>`);
    m.querySelector('[data-send]').onclick = e => withLoading(e.currentTarget, async () => {
      await api(`/api/emp/driver/${d.id}/issue`, { method: 'POST', body: {
        kind: m.querySelector('[data-k]').value, description: m.querySelector('[data-t]').value,
        give_up: !!m.querySelector('[data-give]')?.checked, ...(await empHere()) } });
      m.close(); load();
    }, { okMsg: 'Problema registrado. A central foi avisada.' }).catch(() => { });
  }

  load();
  setInterval(() => { if (document.visibilityState === 'visible' && !typing) load(); }, 10000);
})();
