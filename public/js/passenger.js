/* VAIRO — aplicativo do passageiro */
'use strict';

const S = {
  config: null, user: null,
  origin: null, dest: null,          // {lat,lng,text}
  originConfirmed: false, destConfirmed: false,
  quotes: [], quoteRoute: null, selectedQuote: null,
  payment: null, payMethods: [], testMode: false,
  activeRide: null,
  maps: { home: null, quote: null, ride: null },
  rideLayers: [], quoteLayers: [], driverMarker: null, meMarker: null, accCircle: null,
  statsTimer: null, payTimer: null, confirmTimer: null,
  gps: { lat: null, lng: null, accuracy: null, at: 0, watchId: null, state: 'off' },
  moveAlertShown: false, pickingOnMap: null,
  serverSkew: 0,                     // diferença entre relógio do servidor e do aparelho
};

// atualização automática do app espera a corrida/turno acabar (common.js)
window.vairoBusy = () => !!S.activeRide || !!S.pickingOnMap;

init();

async function init() {
  renderBrand($('#brand'));
  S.config = await api('/api/config').catch(() => ({
    city_name: 'Assis Chateaubriand - PR', center: { lat: -24.4156, lng: -53.5216 },
    welcome_message: 'Olá! Para onde vamos?',
  }));
  $('#auth-logo').innerHTML = LOGO_MARK;

  bindAuth(); bindHome(); bindQuote(); bindRide(); bindProfile(); bindNav();
  bindScreenMenu();

  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data?.type === 'notification-click') refreshActiveRide();
  });

  try {
    const me = await api('/api/me');
    if (me.user.role !== 'passenger') {
      location.href = me.user.role === 'admin' ? '/admin' : '/motorista';
      return;
    }
    S.user = me.user;
    setNotifBadge(me.unread);
    enterApp();
  } catch {
    showScreen('screen-auth');
    setupGoogleButton();
  }
}

/* ================= autenticação ================= */
function bindAuth() {
  $('#tab-login').onclick = () => authTab(true);
  $('#tab-register').onclick = () => { trackOnce('cadastro_tela'); authTab(false); };
  bindForgotPassword();
  $('#form-login').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withLoading(e.target.querySelector('button[type=submit]'), async () => {
      const r = await api('/api/auth/login', {
        method: 'POST', body: { email: f.get('email'), password: f.get('password') },
      });
      if (r.user.role !== 'passenger') { location.href = r.user.role === 'admin' ? '/admin' : '/motorista'; return; }
      S.user = r.user; enterApp();
    }).catch(() => { });
  };
  $('#form-register').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withLoading(e.target.querySelector('button[type=submit]'), async () => {
      const r = await api('/api/auth/register', {
        method: 'POST',
        body: {
          role: 'passenger', name: f.get('name'), phone: f.get('phone'),
          email: f.get('email'), password: f.get('password'), accept_terms: f.get('accept_terms') === 'on',
        },
      });
      S.user = r.user; toast('Conta criada! Bem-vindo(a) 🎉', 'ok'); enterApp();
    }).catch(() => { });
  };
}
function authTab(login) {
  $('#form-login').hidden = !login;
  $('#form-register').hidden = login;
  $('#auth-title').textContent = login ? 'Entrar como Passageiro' : 'Cadastro de Passageiro';
  syncScreenMenu();
}

/* ================= submenu de telas (referência VAIRO) ================= */
function bindScreenMenu() {
  const ride = () => S.activeRide;
  const onRide = (...st) => currentScreen() === 'screen-ride' && !!ride() && st.includes(ride().status);
  const needLogin = 'Entre na sua conta para continuar.';
  const openRide = () => { showScreen('screen-ride'); };

  setupScreenMenu([
    {
      label: 'Login',
      match: () => currentScreen() === 'screen-auth' && !$('#form-login').hidden,
      go: () => {
        if (S.user) return 'Você já entrou na sua conta.';
        showScreen('screen-auth'); authTab(true);
      },
    },
    {
      label: 'Cadastro & Termos',
      match: () => currentScreen() === 'screen-auth' && $('#form-login').hidden,
      go: () => {
        if (S.user) return 'Você já tem uma conta e está conectado(a).';
        showScreen('screen-auth'); authTab(false);
      },
    },
    {
      label: 'Início & Mapa com Preferências',
      match: () => ['screen-home', 'screen-quote'].includes(currentScreen()),
      go: () => {
        if (!S.user) return needLogin;
        if (ride()) { openRide(); return 'Você tem uma corrida em andamento — ela fica no lugar da tela inicial.'; }
        showScreen('screen-home');
      },
    },
    {
      label: 'Busca de Motociclista',
      match: () => onRide('pending_payment', 'requested'),
      go: () => {
        if (!S.user) return needLogin;
        if (!ride() || !['pending_payment', 'requested'].includes(ride().status)) {
          return 'Nenhuma busca em andamento. Peça uma corrida na tela Início.';
        }
        openRide();
      },
    },
    {
      label: 'Viagem Ativa & Chat',
      match: () => onRide('accepted', 'in_progress'),
      go: () => {
        if (!S.user) return needLogin;
        if (!ride() || !['accepted', 'in_progress'].includes(ride().status)) {
          return 'Você não tem uma viagem em andamento agora.';
        }
        openRide();
      },
    },
    {
      label: 'Avaliação & Pagamento',
      match: () => onRide('awaiting_confirmation', 'disputed') || currentScreen() === 'screen-history',
      go: () => {
        if (!S.user) return needLogin;
        if (ride() && ['awaiting_confirmation', 'disputed'].includes(ride().status)) { openRide(); return; }
        // corridas já feitas: é onde ficam o pagamento e a avaliação de cada uma
        showScreen('screen-history'); loadHistory();
      },
    },
  ], () => ({ 'screen-profile': 'Perfil' })[currentScreen()] || '');
}
function setupGoogleButton() {
  if (!S.config.google_client_id) return;
  const slot = $('#google-slot');
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
  s.onload = () => {
    google.accounts.id.initialize({
      client_id: S.config.google_client_id,
      callback: async resp => {
        try {
          const r = await api('/api/auth/google', {
            method: 'POST', body: { credential: resp.credential, role: 'passenger' },
          });
          S.user = r.user; enterApp();
        } catch (err) { toast(err.message, 'err'); }
      },
    });
    google.accounts.id.renderButton(slot, { theme: 'outline', size: 'large', width: 280 });
  };
  document.head.appendChild(s);
}

/* ================= entrada no app ================= */
async function enterApp() {
  await initMaps(S.config);       // só depois do login (a tela de entrada fica leve)
  const rt = $('#rule-timeout');
  if (rt && S.config?.request_timeout_min > 0) rt.textContent = String(S.config.request_timeout_min);
  else if (rt && S.config?.request_timeout_min === 0) {
    // a central desligou o prazo de aceite: a regra fala só do Pix
    rt.closest('li').textContent = 'Se o Pix não for pago no prazo, a corrida é cancelada sozinha.';
  }
  ensureTermsAccepted();
  renderAccountCard($('#account-card'));
  $('#bottomnav').hidden = false;
  $('#btn-notifs').hidden = false;
  $('#btn-notifs').onclick = openNotifications;
  $('#greeting').textContent = S.config.welcome_message;
  fillProfile();
  refreshPushSubscription();
  initPassengerLocation();

  connectSSE({
    notification: n => { notifBanner(n); browserNotify(n.title, n.body || ''); bumpBadge(); },
    ride_update: () => refreshActiveRide(),
    driver_location: d => onDriverLocation(d),
    ride_message: m => onChatMessage(m),
  });

  await loadPaymentMethods();
  await refreshActiveRide();
  if (!S.activeRide) showScreen('screen-home');
  initHomeMap();
  refreshStats();
  clearInterval(S.statsTimer);
  S.statsTimer = setInterval(refreshStats, 15000);
  loadFavorites();
  handleInitialNotificationLink();
}

/** Destino de uma notificação tocada (ver openNotificationLink em common.js). */
window.vairoLinkHandler = async hash => {
  if (!S.user) return;
  if (hash === 'corrida') {
    await refreshActiveRide();
    if (S.activeRide) { showScreen('screen-ride'); return; }
    hash = 'corridas';
  }
  if (hash === 'corridas') { showScreen('screen-history'); loadHistory(); }
  else if (hash === 'perfil' || hash === 'suporte') showScreen('screen-profile');
  else if (hash === 'notificacoes') openNotifications();
};

async function loadPaymentMethods() {
  try {
    const f = await api('/api/public/fares');
    S.payMethods = f.payment_methods;
    S.testMode = f.test_mode;
    S.payment = (f.payment_methods.find(m => m.enabled) || {}).method || 'dinheiro';
  } catch { S.payMethods = []; }
}

function bumpBadge() {
  const cur = Number($('#notif-badge')?.textContent || 0);
  setNotifBadge(cur + 1);
}

function bindNav() {
  $$('.bottomnav button').forEach(b => b.onclick = () => {
    const id = b.dataset.screen;
    if (id === 'screen-home' && S.activeRide) { showScreen('screen-ride'); return; }
    showScreen(id);
    if (id === 'screen-history') loadHistory();
    if (id === 'screen-profile') {
      fillProfile(); loadFavorites(); loadSupport(); loadCoupons(); loadReferral();
      renderNotificationStatus($('#notif-status'));
    }
  });
}

/* ================= GPS contínuo ================= */
/**
 * O marcador do passageiro acompanha o aparelho de verdade: `watchPosition`
 * atualiza posição, precisão e horário. Posições inválidas, imprecisas demais
 * ou antigas não são tratadas como atuais.
 */
function startGpsWatch() {
  if (!navigator.geolocation) { setGpsState('off', 'GPS indisponível neste navegador'); return; }
  if (S.gps.watchId != null) return;
  setGpsState('wait', 'Obtendo sua localização…');
  S.gps.watchId = navigator.geolocation.watchPosition(
    pos => onGpsFix(pos),
    err => {
      if (err.code === 1) {
        navigator.geolocation.clearWatch(S.gps.watchId); S.gps.watchId = null;
        setGpsState('off', 'Localização bloqueada — toque para ver como liberar');
      } else {
        setGpsState('off', err.code === 3 ? 'GPS sem resposta — procurando sinal…' : 'Sem sinal de GPS no momento');
      }
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 });
}

function onGpsFix(pos) {
  const { latitude: lat, longitude: lng, accuracy } = pos.coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;
  const maxAcc = 150;
  const prev = { lat: S.gps.lat, lng: S.gps.lng };
  S.gps = { ...S.gps, lat, lng, accuracy, at: Date.now() };
  setGpsState(accuracy > maxAcc ? 'weak' : 'ok',
    accuracy > maxAcc ? `Sinal fraco (±${Math.round(accuracy)} m)` : `GPS ativo (±${Math.round(accuracy)} m)`);

  drawMeOnMaps(lat, lng, accuracy);

  // durante a corrida, compartilha a posição SÓ com o mototaxista dela
  shareMyLocation(lat, lng, accuracy);
  updateDriverDistance();

  // avisa se o passageiro se afastou do ponto de embarque escolhido
  if (accuracy <= maxAcc) checkPickupDrift(lat, lng, prev);
}

/**
 * Envia a posição ao mototaxista da corrida, de forma econômica: no máximo a
 * cada 4 s, e parado (menos de 10 m) só a cada 30 s. Antes do aceite e depois
 * do fim da corrida nada é enviado.
 */
function shareMyLocation(lat, lng, accuracy) {
  const r = S.activeRide;
  if (!r || !r.driver || !['accepted', 'in_progress'].includes(r.status)) return;
  const t = Date.now(), last = S.gps.sent;
  if (last && t - last.at < 4000) return;
  if (last && haversineClient(lat, lng, last.lat, last.lng) < 10 && t - last.at < 30000) return;
  S.gps.sent = { lat, lng, at: t };
  api(`/api/rides/${r.id}/location`, { method: 'POST', body: { lat, lng, accuracy_m: accuracy } }).catch(() => { });
}

/**
 * Localização com consentimento: explica antes de o navegador pedir, respeita
 * o "não" (não pergunta de novo sozinho) e, bloqueada, ensina a liberar.
 */
async function initPassengerLocation() {
  const st = await locationPermission();
  if (st === 'unsupported') { setGpsState('off', 'GPS indisponível neste navegador'); return; }
  if (st === 'granted') { startGpsWatch(); return; }
  if (st === 'denied') { setGpsState('off', 'Localização bloqueada — toque para ver como liberar'); return; }
  if (localStorage.getItem('vairo_loc_choice_passenger') === 'no') {
    setGpsState('off', 'Localização desligada — toque para ativar'); return;
  }
  if (await askLocationConsent('passenger')) startGpsWatch();
  else setGpsState('off', 'Localização desligada — toque para ativar');
}
/** Pedido feito pela própria pessoa (botão): pergunta de novo, mesmo após "não". */
async function requestLocationByUser() {
  const st = await locationPermission();
  if (st === 'denied' || st === 'unsupported') { showLocationHelp(); return false; }
  if (st === 'prompt' && !await askLocationConsent('passenger', { force: true })) return false;
  startGpsWatch();
  return true;
}

// tocar no indicador de GPS desligado/bloqueado: ativa ou ensina a liberar
document.addEventListener('click', e => {
  const chip = e.target.closest?.('.gps-chip');
  if (chip && S.user && S.gps.state === 'off') requestLocationByUser();
});

function setGpsState(state, label) {
  S.gps.state = state;
  const cls = state === 'ok' ? '' : (state === 'weak' ? 'weak' : 'off');
  const icon = state === 'ok' ? '🛰️' : (state === 'weak' ? '📶' : '⚠️');
  $$('.gps-chip').forEach(el => {
    el.className = `gps-chip ${cls}`;
    el.textContent = `${icon} ${label}`;
  });
}

/** Mantém o marcador "você" e o círculo de precisão nos mapas visíveis. */
function drawMeOnMaps(lat, lng, accuracy) {
  for (const map of [S.maps.home, S.maps.ride]) {
    if (!map) continue;
    if (!map._meMarker) {
      map._meMarker = placeMarker(map, lat, lng, MARK.me, 'Você');
      map._accCircle = accuracyCircle(map, lat, lng, accuracy);
    } else {
      moveMarkerSmooth(map._meMarker, lat, lng);
      map._accCircle.setLatLng([lat, lng]).setRadius(accuracy);
    }
  }
}

/** Se a origem escolhida ficou longe de onde o passageiro está, pergunta. */
function checkPickupDrift(lat, lng, prev) {
  if (!S.origin || S.moveAlertShown) return;
  const ride = S.activeRide;
  if (ride && !['pending_payment', 'requested', 'accepted'].includes(ride.status)) return;
  const ref = ride ? ride.origin : S.origin;
  const dist = haversineClient(lat, lng, ref.lat, ref.lng);
  if (dist < 80) return;
  S.moveAlertShown = true;
  showMoveAlert(lat, lng, Math.round(dist));
}

function haversineClient(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = d => d * Math.PI / 180;
  const dLat = r(lat2 - lat1), dLng = r(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

async function showMoveAlert(lat, lng, dist) {
  const rev = await api(`/api/geo/reverse?lat=${lat}&lng=${lng}`).catch(() => null);
  const text = rev?.text || `Ponto no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
  const m = openModal(`
    <h3>📍 Você mudou de localização</h3>
    <p class="muted mb">Percebemos que você está a cerca de <b>${fmt.dist(dist)}</b> do ponto
    de embarque escolhido. Deseja atualizar?</p>
    <div class="list-item"><div class="li-main">
      <div class="li-sub">Nova posição</div><div class="li-title">${escapeHtml(text)}</div></div></div>
    <button class="btn btn-primary mt" data-upd>Atualizar local de embarque</button>
    <button class="btn btn-outline mt" data-keep>Manter o local selecionado</button>`,
    { onClose: () => { setTimeout(() => { S.moveAlertShown = false; }, 60000); } });

  $('[data-upd]', m).onclick = () => withLoading($('[data-upd]', m), async () => {
    if (S.activeRide) {
      const r = await api(`/api/rides/${S.activeRide.id}/pickup`, {
        method: 'PATCH', body: { lat, lng, text },
      });
      toast(S.activeRide.driver
        ? `Embarque atualizado (${fmt.dist(r.moved_m)}). O mototaxista foi avisado.`
        : 'Ponto de embarque atualizado.', 'ok');
      await refreshActiveRide();
    } else {
      S.origin = { lat, lng, text };
      S.originConfirmed = true;
      $('#in-origin').value = text;
      placeHomePin(S.origin, 'origin');
      toast('Ponto de embarque atualizado.', 'ok');
    }
    m.close();
  });
  $('[data-keep]', m).onclick = () => m.close();
}

function centerOnMe(map) {
  if (S.gps.watchId == null) { requestLocationByUser(); return; }
  if (S.gps.lat == null) { toast('Ainda estamos obtendo sua localização.', 'err'); return; }
  map?.setView([S.gps.lat, S.gps.lng], 16);
}

/* ================= tela inicial ================= */
let homeMarkers = [];
function initHomeMap() {
  if (S.maps.home) return;
  S.maps.home = makeMap('map-home', S.config.center, 14);
  addMapTools('map-home', S.maps.home, true);
}

// Se o Mapbox for recusado em tempo de execução, refaz os mapas no OpenStreetMap
document.addEventListener('maps-provider-changed', () => {
  for (const k of ['home', 'quote', 'ride']) {
    try { S.maps[k]?.remove(); } catch { /* já destruído */ }
    const el = document.getElementById(`map-${k}`);
    if (el) el.innerHTML = '';
    S.maps[k] = null;
  }
  homeMarkers = []; S.rideLayers = []; S.quoteLayers = []; S.driverMarker = null;
  delete homePins.origin; delete homePins.dest;
  initHomeMap();
  if (S.origin) placeHomePin(S.origin, 'origin');
  if (S.dest) placeHomePin(S.dest, 'dest');
  if (S.activeRide) renderRideMap();
  if (S.gps.lat != null) drawMeOnMaps(S.gps.lat, S.gps.lng, S.gps.accuracy || 30);
});

/** Botões sobre o mapa: centralizar em mim e escolher ponto tocando no mapa. */
function addMapTools(elId, map, allowPick) {
  if (!map) return;
  const host = document.getElementById(elId);
  const tools = document.createElement('div');
  tools.className = 'map-tools';
  tools.innerHTML = `<button type="button" title="Centralizar em mim" aria-label="Centralizar o mapa na minha localização" data-center>🎯</button>` +
    (allowPick ? `<button type="button" title="Escolher no mapa" aria-label="Marcar o local tocando no mapa" data-pick>📌</button>` : '');
  host.appendChild(tools);
  $('[data-center]', tools).onclick = () => centerOnMe(map);
  if (allowPick) $('[data-pick]', tools).onclick = () => startMapPick(map, host);
}

/**
 * Ajuste fino do ponto, como nos apps de mobilidade: o pino fica fixo no
 * centro e a pessoa arrasta o mapa até o lugar exato (ou toca nele). O
 * endereço só é consultado ao confirmar (uma consulta, não uma por movimento).
 */
function startAdjust(which, start) {
  initHomeMap();
  const map = S.maps.home, host = document.getElementById('map-home');
  if (!map || !map.getCenter || S.pickingOnMap) return;
  S.pickingOnMap = which;
  const c = start || (which === 'origin' ? S.origin : S.dest) || (S.gps.lat != null ? { lat: S.gps.lat, lng: S.gps.lng } : S.config.center);
  map.setView([c.lat, c.lng], 17);
  host.classList.add('adjusting');
  host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  homePins[which]?.remove(); delete homePins[which];
  const pin = document.createElement('div');
  pin.className = 'center-pin';
  pin.innerHTML = (which === 'origin' ? MARK.origin : MARK.dest).replace('class="vpin"', 'class=""');
  const hint = document.createElement('div');
  hint.className = 'map-hint';
  hint.textContent = which === 'origin' ? 'Arraste o mapa até o ponto exato do EMBARQUE' : 'Arraste o mapa até o DESTINO';
  const bar = document.createElement('div');
  bar.className = 'adjust-bar';
  bar.innerHTML = `<button class="btn btn-outline btn-sm" type="button" data-cancel>Cancelar</button>
    <button class="btn btn-primary btn-sm" type="button" data-ok>${which === 'origin' ? 'Confirmar embarque aqui' : 'Confirmar destino aqui'}</button>`;
  host.append(pin, hint, bar);
  const onTap = e => map.setView([e.latlng.lat, e.latlng.lng]);
  map.on('click', onTap);
  const end = () => {
    map.off('click', onTap);
    pin.remove(); hint.remove(); bar.remove();
    host.classList.remove('adjusting');
    S.pickingOnMap = null;
  };
  $('[data-cancel]', bar).onclick = () => {
    end();
    const prev = which === 'origin' ? S.origin : S.dest;
    if (prev) placeHomePin(prev, which);
  };
  $('[data-ok]', bar).onclick = () => withLoading($('[data-ok]', bar), async () => {
    const { lat, lng } = map.getCenter();
    const rev = await api(`/api/geo/reverse?lat=${lat}&lng=${lng}`).catch(() => null);
    if (rev && !rev.in_coverage) throw new Error('Esse ponto está fora da área de atendimento.');
    const text = rev?.text || `Ponto no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    const point = { lat, lng, text };
    end();
    if (which === 'origin') { S.origin = point; S.originConfirmed = true; $('#in-origin').value = text; }
    else { S.dest = point; S.destConfirmed = true; $('#in-dest').value = text; }
    placeHomePin(point, which);
    toast(`${which === 'origin' ? 'Embarque' : 'Destino'} definido${rev?.exact ? '' : ' (endereço aproximado — o ponto no mapa é o que vale)'}.`, 'ok');
  });
}

/** Seleção manual do ponto tocando no mapa (pedido comum em bairros sem número). */
function startMapPick(map, host) {
  if (S.pickingOnMap) return;
  const which = S.origin && !S.dest ? 'dest' : 'origin';
  if (map.getCenter) { startAdjust(which); return; }
  const hint = document.createElement('div');
  hint.className = 'map-hint';
  hint.textContent = which === 'origin'
    ? 'Toque no mapa para marcar o EMBARQUE' : 'Toque no mapa para marcar o DESTINO';
  host.appendChild(hint);
  S.pickingOnMap = which;

  const onClick = async e => {
    map.off('click', onClick);
    hint.remove();
    S.pickingOnMap = null;
    const { lat, lng } = e.latlng;
    const rev = await api(`/api/geo/reverse?lat=${lat}&lng=${lng}`).catch(() => null);
    if (rev && !rev.in_coverage) {
      toast('Esse ponto está fora da área de atendimento.', 'err');
      return;
    }
    const text = rev?.text || `Ponto no mapa (${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    const point = { lat, lng, text };
    if (which === 'origin') {
      S.origin = point; S.originConfirmed = true; $('#in-origin').value = text;
    } else {
      S.dest = point; S.destConfirmed = true; $('#in-dest').value = text;
    }
    placeHomePin(point, which);
    toast(`${which === 'origin' ? 'Embarque' : 'Destino'} marcado no mapa${rev?.exact ? '' : ' (endereço aproximado)'}.`, 'ok');
  };
  map.on('click', onClick);
}

/**
 * O número digitado não está mapeado: o pino foi para o centro da rua.
 * Pede ao passageiro o toque no ponto exato — e GRAVA a posição no servidor,
 * para a próxima busca desse endereço (de qualquer pessoa) acertar direto.
 */
function startNumberAdjust(which, p) {
  initHomeMap();
  const map = S.maps.home, host = document.getElementById('map-home');
  const finish = (lat, lng, adjusted) => {
    const point = { lat, lng, text: p.text };
    if (which === 'origin') { S.origin = point; S.originConfirmed = true; $('#in-origin').value = p.text; }
    else { S.dest = point; S.destConfirmed = true; $('#in-dest').value = p.text; }
    placeHomePin(point, which);
    if (adjusted && p.street && p.number) {
      api('/api/geo/learn', {
        method: 'POST',
        body: { street: p.street, number: Number(p.number), lat, lng },
      }).then(() => toast('Ponto exato salvo — a próxima busca desse endereço já acerta. 🎯', 'ok'))
        .catch(() => { });
    }
  };
  if (!map || !host) { finish(p.lat, p.lng, false); return; }

  // remove ajuste anterior pendente, se houver
  host.querySelector('.map-hint')?.remove();
  placeHomePin(p, which);
  map.setView([p.lat, p.lng], 17);
  host.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const hint = document.createElement('div');
  hint.className = 'map-hint';
  hint.innerHTML = `O nº ${escapeHtml(String(p.number))} não está no mapa ainda —
    toque no PONTO EXATO (portão/fachada)
    <button type="button" data-asis style="margin-left:6px;padding:2px 10px;border-radius:8px;
      border:1px solid rgba(255,255,255,.5);background:transparent;color:inherit;cursor:pointer">
      Usar assim mesmo</button>`;
  host.appendChild(hint);

  const done = (lat, lng, adjusted) => {
    map.off('click', onClick);
    hint.remove();
    finish(lat, lng, adjusted);
  };
  const onClick = e => done(e.latlng.lat, e.latlng.lng, true);
  map.on('click', onClick);
  hint.querySelector('[data-asis]').onclick = () => done(p.lat, p.lng, false);
}

async function refreshStats() {
  try {
    const st = await api('/api/public/stats');
    $('#online-chip').textContent = st.online_drivers === 0
      ? '🏍️ Nenhum mototaxista disponível agora'
      : `🏍️ ${st.online_drivers} mototaxista${st.online_drivers > 1 ? 's' : ''} disponíve${st.online_drivers > 1 ? 'is' : 'l'} agora`;
    if (S.maps.home) {
      homeMarkers.forEach(m => m.remove());
      homeMarkers = st.markers.map(m => emojiMarker(S.maps.home, m.lat, m.lng, '🏍️'));
    }
  } catch { /* silencioso */ }
}

function bindHome() {
  const pick = which => p => {
    // "rua + número" sem posição conhecida: o pino cai no centro da rua —
    // em vez de aceitar um ponto errado, pedimos o ajuste no mapa
    if (p.approx && p.number) { startNumberAdjust(which, p); return; }
    if (which === 'origin') { S.origin = p; S.originConfirmed = true; }
    else { S.dest = p; S.destConfirmed = true; }
    placeHomePin(p, which);
  };
  setupAutocomplete($('#in-origin'), $('#ac-origin'),
    pick('origin'), () => { S.originConfirmed = false; previewRoute(); });
  setupAutocomplete($('#in-dest'), $('#ac-dest'),
    pick('dest'), () => { S.destConfirmed = false; previewRoute(); });

  $('#btn-adjust-origin').onclick = () => startAdjust('origin');
  $('#btn-adjust-dest').onclick = () => startAdjust('dest');
  $('#btn-mylocation').onclick = () => withLoading($('#btn-mylocation'), async () => {
    if (S.gps.watchId == null && !await requestLocationByUser()) return;
    const pos = S.gps.lat != null && Date.now() - S.gps.at < 30000
      ? { lat: S.gps.lat, lng: S.gps.lng }
      : await getPosition();
    const rev = await api(`/api/geo/reverse?lat=${pos.lat}&lng=${pos.lng}`)
      .catch(() => ({ text: 'Minha localização atual', in_coverage: true }));
    if (!rev.in_coverage) throw new Error('Você está fora da área de atendimento da VAIRO.');
    S.origin = { ...pos, text: rev.text };
    S.originConfirmed = true;
    $('#in-origin').value = rev.text;
    placeHomePin(S.origin, 'origin');
    if (S.maps.home) S.maps.home.setView([pos.lat, pos.lng], 16);
  });

  $('#btn-quote').onclick = () => withLoading($('#btn-quote'), async () => {
    if (!S.origin || !S.originConfirmed) {
      throw new Error('Escolha o local de embarque na lista de sugestões, no mapa ou use sua localização.');
    }
    if (!S.dest || !S.destConfirmed) {
      throw new Error('Escolha o destino na lista de sugestões ou marque no mapa.');
    }
    const fresh = S.preview && S.preview.key === pointsKey() && Date.now() - S.preview.at < 7 * 60_000;
    const r = fresh ? S.preview.r : await api('/api/quotes', { method: 'POST', body: { origin: S.origin, dest: S.dest } });
    // a prévia pode ser de minutos atrás: a quantidade de mototaxistas é a de agora
    if (fresh) r.online_drivers = (await api('/api/public/stats').catch(() => null))?.online_drivers ?? r.online_drivers;
    S.quotes = r.quotes; S.quoteRoute = r.route; S.selectedQuote = null;
    S.payMethods = r.payment_methods; S.testMode = r.test_mode;
    renderQuotes(r);
    showScreen('screen-quote');
  });
}

const homePins = {};
function placeHomePin(p, kind) {
  if (!S.maps.home) return;
  homePins[kind]?.remove();
  homePins[kind] = placeMarker(S.maps.home, p.lat, p.lng, kind === 'origin' ? MARK.origin : MARK.dest,
    kind === 'origin' ? 'Embarque' : 'Destino');
  if (!(S.origin && S.dest)) S.maps.home.setView([p.lat, p.lng], 15);
  previewRoute();
}

const pointsKey = () => S.origin && S.dest
  ? `${S.origin.lat.toFixed(6)},${S.origin.lng.toFixed(6)}|${S.dest.lat.toFixed(6)},${S.dest.lng.toFixed(6)}` : '';
let _previewSeq = 0, _previewLine = null;

/**
 * Com embarque e destino escolhidos, mostra o trajeto POR RUAS no mapa, com
 * distância e tempo. Usa a mesma cotação que o botão "Ver preços" abre (uma
 * chamada só). Sem serviço de rotas, avisa que a distância é estimada.
 */
async function previewRoute() {
  const box = $('#route-info');
  if (!box) return;
  const ready = S.origin && S.dest && S.originConfirmed && S.destConfirmed;
  if (!ready) { box.hidden = true; _previewLine?.remove(); _previewLine = null; return; }
  const key = pointsKey();
  if (S.preview?.key === key && Date.now() - S.preview.at < 7 * 60_000) return;
  const seq = ++_previewSeq;
  box.hidden = false;
  box.innerHTML = '<span class="chip soft">🛣️ Calculando o trajeto…</span>';
  try {
    const r = await api('/api/quotes', { method: 'POST', body: { origin: S.origin, dest: S.dest } });
    if (seq !== _previewSeq || key !== pointsKey()) return;
    S.preview = { key, at: Date.now(), r };
    const q = r.quotes[0];
    _previewLine?.remove();
    _previewLine = S.maps.home && r.route.geometry?.length > 1 ? drawRoute(S.maps.home, r.route.geometry) : null;
    if (_previewLine) S.maps.home.fitBounds(_previewLine.getBounds(), { padding: [40, 40] });
    box.innerHTML = r.route.estimated
      ? `<span class="chip soft">≈ ${fmt.dist(q.distance_m)} · ~${fmt.dur(q.duration_s)}</span>
         <span class="warn">⚠️ Serviço de rotas indisponível agora: distância estimada.</span>`
      : `<span class="chip yellow">🛣️ ${fmt.dist(q.distance_m)} por ruas</span>
         <span class="chip soft">⏱️ ~${fmt.dur(q.duration_s)}</span>
         <span class="chip soft">a partir de ${fmt.money(Math.min(...r.quotes.map(x => x.price_cents)))}</span>`;
  } catch (e) {
    if (seq !== _previewSeq) return;
    box.innerHTML = `<span class="warn">⚠️ Não foi possível calcular o trajeto agora (${escapeHtml(e.message)}).</span>`;
  }
}

/**
 * Autocomplete de endereços. As sugestões da base local, do Mapbox e do
 * OpenStreetMap já vêm com a coordenada; as do Google (lojas e locais pelo
 * nome) têm a posição buscada só quando a pessoa escolhe. Digitar depois de
 * escolher invalida a seleção: o texto nunca fica diferente do ponto
 * realmente usado no cálculo.
 */
function setupAutocomplete(input, list, onPick, onEdit) {
  let timer = null, lastQuery = '';
  // Sugestões do Google (lojas e locais pelo nome): a digitação e a escolha
  // formam uma sessão; a coordenada só é buscada quando a pessoa escolhe.
  let session = null;
  const newSession = () => (crypto.randomUUID?.()
    || `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

  /** Desenha os resultados (busca ou sugestões) e trata a escolha. */
  const render = (results, sess, groups) => {
    const KIND = { bairro: 'Bairro', local: 'Referência', rua: 'Rua', endereco: 'Endereço', google: 'Google Maps', fav: 'Favorito', recente: 'Recente' };
    let html = '';
    results.forEach((r, i) => {
      if (groups?.[i]) html += `<div class="ac-head">${escapeHtml(groups[i])}</div>`;
      const num = r.number_how === 'exato' ? ' · nº confirmado ✅'
        : r.number_how === 'localizado' ? ' · nº localizado ✅'
        : r.number_how === 'interpolado' ? ' · nº estimado'
          : r.number_how === 'centro' ? ' · ajuste o ponto no mapa' : '';
      const tag = r.kind && KIND[r.kind] ? `<span class="ac-kind ac-${r.kind}">${KIND[r.kind]}</span> ` : '';
      const detalhe = r.needs_details
        ? `<span class="muted small">${tag}${escapeHtml(r.secondary || 'Local encontrado no Google Maps')}</span>`
        : `<span class="muted small">${tag}${r.distance_m != null ? `${fmt.dist(r.distance_m)} do centro` : ''}${num}${r.in_coverage === false ? ' · FORA DE ÁREA' : ''}</span>`;
      html += `<button type="button" data-i="${i}">${escapeHtml(r.text)}<br>${detalhe}</button>`;
    });
    list.innerHTML = html;
    list.hidden = false;
    bindPick(results, sess);
  };

  /**
   * Antes de digitar: só os atalhos da própria pessoa (favoritos e destinos
   * recentes). Lugares da cidade (referências, bairros, lojas) aparecem só
   * enquanto ela digita, de acordo com o que escreveu.
   */
  const showSuggestions = async () => {
    if (input.value.trim().length >= 2) return;
    const favs = (S.favorites || []).map(f => ({ text: f.text, lat: f.lat, lng: f.lng, in_coverage: true, kind: 'fav', label: f.label }));
    const items = [], groups = {};
    const add = (title, arr) => { if (!arr.length) return; groups[items.length] = title; items.push(...arr); };
    add('⭐ Seus favoritos', favs);
    if (input.id === 'in-dest') {
      if (!S.recent) S.recent = (await api('/api/geo/recent').catch(() => ({ recent: [] }))).recent;
      add('🕘 Destinos recentes', S.recent.filter(r => !favs.some(f => f.text === r.text))
        .map(r => ({ ...r, in_coverage: true, kind: 'recente' })));
    }
    if (input.value.trim().length >= 2 || document.activeElement !== input) return;
    if (!items.length) { list.hidden = true; return; }
    lastQuery = '';
    render(items, null, groups);
  };

  input.addEventListener('input', () => {
    onEdit?.();
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { if (q.length === 0) showSuggestions(); else list.hidden = true; return; }
    if (q === lastQuery) return;
    lastQuery = q;
    if (!session) session = newSession();
    const sess = session;
    list.innerHTML = '<button type="button" disabled>Buscando…</button>';
    list.hidden = false;
    // espera o usuário parar de digitar: menos chamadas, menos custo
    timer = setTimeout(() => runSearch(q, sess, false), 450);
  });

  /**
   * Busca. A comum usa a base da cidade (e o Google/Mapbox, se configurados).
   * O OpenStreetMap público (Nominatim) só entra quando a pessoa pede — Enter
   * ou "Buscar no OpenStreetMap" —, como manda a política de uso dele.
   */
  /** Onde a pessoa está (embarque escolhido ou GPS): a busca começa por perto. */
  function nearParam() {
    const p = S.origin?.lat != null ? S.origin : S.gps?.lat != null ? S.gps : null;
    return p ? `&lat=${p.lat.toFixed(5)}&lng=${p.lng.toFixed(5)}` : '';
  }

  async function runSearch(q, sess, deep) {
    if (deep) { list.innerHTML = '<button type="button" disabled>Buscando no OpenStreetMap…</button>'; list.hidden = false; }
    try {
      const { results } = await api(`/api/geo/search?q=${encodeURIComponent(q)}`
        + `&session=${encodeURIComponent(sess || '')}${deep ? '&deep=1' : ''}${nearParam()}`);
      if (q !== lastQuery) return;          // a pessoa já digitou outra coisa
      const more = deep ? '' : `<button type="button" class="ac-deep" data-deep>🔎 Não achou? Buscar no OpenStreetMap</button>`;
      if (!results.length) {
        list.innerHTML = `<div class="ac-empty">
          <b>Não encontramos "${escapeHtml(q)}".</b><br>
          Confira a grafia, tente o nome da rua com o bairro (ex.: "Rua Paraná, Centro")
          ou um ponto conhecido perto. Se não achar, use 📌 e marque o lugar no mapa.</div>${more}`;
      } else {
        render(results, sess);
        if (more) list.insertAdjacentHTML('beforeend', more);
      }
      list.hidden = false;
      const d = list.querySelector('[data-deep]');
      if (d) d.onclick = () => runSearch(q, sess, true);
    } catch (e) {
      list.innerHTML = `<button type="button" disabled>${escapeHtml(e.message)}</button>`;
    }
  }
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = input.value.trim();
    if (q.length < 2) return;
    clearTimeout(timer);
    lastQuery = q;
    runSearch(q, session, true);
  });

  function bindPick(results, sess) {
        $$('button[data-i]', list).forEach(b => b.onclick = async () => {
          let r = results[Number(b.dataset.i)];
          // sugestão do Google: busca a posição do lugar agora
          if (r.needs_details && r.place_id) {
            const nome = r.text;
            b.disabled = true;
            b.textContent = 'Localizando…';
            try {
              const { place } = await api(`/api/geo/place?place_id=${encodeURIComponent(r.place_id)}`
                + `&session=${encodeURIComponent(sess)}&text=${encodeURIComponent(nome)}`);
              r = place;
            } catch (e) {
              toast(e.message, 'err');
              list.hidden = true;
              return;
            } finally {
              if (sess && session === sess) session = null;     // a escolha encerra a sessão
            }
          }
          if (!r.in_coverage) {
            toast(`"${r.text}" está fora da área de atendimento (${fmt.dist(r.distance_m)} do centro).`, 'err');
            list.hidden = true;
            return;
          }
          input.value = r.text;
          list.hidden = true;
          onPick({
            lat: r.lat, lng: r.lng, text: r.text,
            approx: !!r.approx, street: r.street, number: r.number,
            number_how: r.number_how,
          });
        });
  }
  input.addEventListener('focus', () => {
    if (!input.value.trim()) { showSuggestions(); return; }
    if (list.innerHTML && input.value.length >= 2) list.hidden = false;
  });
  document.addEventListener('click', e => {
    if (!list.contains(e.target) && e.target !== input) list.hidden = true;
  });
}

async function loadFavorites() {
  try {
    const { favorites } = await api('/api/favorites');
    S.favorites = favorites;
    $('#fav-chips').innerHTML = favorites.map(f =>
      `<button class="chip soft" data-id="${f.id}" title="${escapeHtml(f.text)}">⭐ ${escapeHtml(f.label)}</button>`).join('');
    $$('#fav-chips .chip').forEach(b => b.onclick = () => {
      const f = favorites.find(x => x.id === b.dataset.id);
      S.dest = { lat: f.lat, lng: f.lng, text: f.text };
      S.destConfirmed = true;
      $('#in-dest').value = f.text;
      placeHomePin(S.dest, 'dest');
    });
    $('#fav-list').innerHTML = favorites.length ? favorites.map(f => `
      <div class="list-item">
        <div class="li-main"><div class="li-title">⭐ ${escapeHtml(f.label)}</div><div class="li-sub">${escapeHtml(f.text)}</div></div>
        <button class="btn btn-danger btn-sm" data-del="${f.id}">Remover</button>
      </div>`).join('') : '<p class="muted small">Nenhum favorito salvo.</p>';
    $$('#fav-list [data-del]').forEach(b => b.onclick = async () => {
      await api(`/api/favorites/${b.dataset.del}`, { method: 'DELETE' });
      loadFavorites();
    });
  } catch { /* sem favoritos */ }
}

/* ================= cotação e pagamento ================= */
function bindQuote() {
  $('#btn-quote-back').onclick = () => showScreen('screen-home');
  $('#btn-request').onclick = () => requestRide($('#btn-request'));
}

function renderQuotes(r) {
  const q0 = S.quotes[0];
  // procedência da rota: o passageiro vê se é rota de moto, de carro ou estimativa
  const PROC = {
    two_wheeler: '<span class="pill green">rota de motocicleta</span>',
    drive: '<span class="pill blue">rota por ruas</span>',
    estimativa: '<span class="pill yellow">distância estimada</span>',
  };
  const procedencia = PROC[r.route.mode] || '';
  const aviso = r.route.estimated
    ? '<br><span class="muted small warn-text">⚠️ O serviço de rotas está indisponível agora: a distância e o tempo são estimados.</span>'
    : r.route.mode_fallback
      ? '<br><span class="muted small">⚠️ Sem rota de motocicleta para este trajeto; usamos a rota de carro.</span>'
      : '';

  $('#quote-summary').innerHTML =
    `📍 ${escapeHtml(S.origin.text)}<br>🏁 ${escapeHtml(S.dest.text)}<br>` +
    `Distância: <b>${fmt.dist(q0.distance_m)}</b> · Tempo estimado: <b>${fmt.dur(q0.duration_s)}</b>` +
    ` · ${procedencia}${aviso}` +
    `<br>🏍️ ${r.online_drivers} mototaxista(s) próximos disponíveis` +
    `<br><a class="gmaps-link" href="${googleMapsDirUrl(S.dest, S.origin)}" target="_blank" rel="noopener">🗺️ Ver o trajeto no Google Maps</a>`;

  const DESC = {
    economica: 'Para o dia a dia, o menor preço',
    prioridade: 'Corrida com prioridade, chega mais rápido',
  };
  const ICON = { economica: '🛵', prioridade: '⚡' };
  $('#quote-cards').innerHTML = S.quotes.map(q => `
    <button class="cat-card" data-id="${q.id}">
      <span class="cico">${ICON[q.category] || '🏍️'}</span>
      <span class="cinfo">
        <span class="cname">${escapeHtml(q.label)}</span><br>
        <span class="cdesc">${DESC[q.category] || ''}</span>
      </span>
      <span class="cprice">${fmt.money(q.price_cents)}</span>
    </button>`).join('');
  $$('#quote-cards .cat-card').forEach(c => c.onclick = () => {
    $$('#quote-cards .cat-card').forEach(x => x.classList.remove('selected'));
    c.classList.add('selected');
    S.selectedQuote = S.quotes.find(q => q.id === c.dataset.id);
    applyCouponToCards();
  });
  renderQuoteCoupon();

  // formas de pagamento reais, vindas do servidor
  const ICONS = { pix: '⚡', cartao: '💳', dinheiro: '💵' };
  $('#pay-options').innerHTML = S.payMethods.map(m => `
    <button class="pay-option ${m.method === S.payment ? 'selected' : ''}"
            data-pay="${m.method}" ${m.enabled ? '' : 'disabled'}>
      <span class="pico">${ICONS[m.method]}</span>
      <span class="pinfo">
        <span class="pname">${escapeHtml(m.label)}</span>
        ${m.note ? `<br><span class="pnote">${escapeHtml(m.note)}</span>` : ''}
      </span>
      ${m.enabled ? '' : '<span class="pill gray">indisponível</span>'}
    </button>`).join('');
  $$('#pay-options .pay-option').forEach(b => b.onclick = () => {
    $$('#pay-options .pay-option').forEach(x => x.classList.remove('selected'));
    b.classList.add('selected');
    S.payment = b.dataset.pay;
    updateRequestButton();
  });

  $('#quote-testbar').hidden = !S.testMode;
  $('#quote-expire').textContent =
    `Preços válidos até ${fmt.time(q0.expires_at)}. O valor é calculado e conferido no servidor.`;
  updateRequestButton();

  setTimeout(() => {
    // o mapa é reaproveitado entre cotações: no Mapbox, cada mapa criado
    // conta como um carregamento na franquia mensal
    if (!S.maps.quote) S.maps.quote = makeMap('map-quote', S.origin, 14);
    const map = S.maps.quote;
    if (!map) return;
    S.quoteLayers.forEach(l => l.remove());
    const line = drawRoute(map, r.route.geometry);
    S.quoteLayers = [
      placeMarker(map, S.origin.lat, S.origin.lng, MARK.origin, 'Embarque'),
      placeMarker(map, S.dest.lat, S.dest.lng, MARK.dest, 'Destino'),
      line,
    ];
    map.invalidateSize();        // a tela acabou de aparecer: mede antes de enquadrar
    map.fitBounds(line.getBounds(), { padding: [30, 30] });
  }, 60);
}

function updateRequestButton() {
  const btn = $('#btn-request');
  btn.disabled = !S.selectedQuote || !S.payment;
  if (!S.selectedQuote) { btn.textContent = 'Escolha a categoria'; return; }
  const label = { pix: 'Pagar com Pix', cartao: 'Pagar com cartão', dinheiro: 'Confirmar (pago em dinheiro)' };
  const total = priceWithCoupon(S.selectedQuote.price_cents);
  btn.textContent = total === 0 ? 'Confirmar corrida grátis 🎟️'
    : `${label[S.payment] || 'Confirmar'} — ${fmt.money(total)}`;
}

async function requestRide(btn) {
  if (!S.selectedQuote) return;
  await withLoading(btn, async () => {
    const r = await api('/api/rides', {
      method: 'POST',
      body: { quote_id: S.selectedQuote.id, payment_method: S.payment,
        ...(S.coupon && couponDiscount(S.coupon, S.selectedQuote.price_cents) ? { coupon_code: S.coupon.code } : {}) },
    });
    S.activeRide = r.ride;
    if (window.Notification?.permission === 'granted') enablePush();
    else setTimeout(() => maybeAskPushSoftly('Avisamos quando o mototaxista aceitar, estiver chegando e chegar.'), 1500);
    renderRide();
    showScreen('screen-ride');
  }).catch(async e => {
    if (e.code === 'tarifa_mudou' || ((e.status === 409 || e.status === 410) && /cotação/i.test(e.message))) {
      // o preço mudou (faixa de horário virou) ou a cotação venceu/já foi usada:
      // calcula de novo e mostra o valor antes de confirmar
      try {
        const r = await api('/api/quotes', { method: 'POST', body: { origin: S.origin, dest: S.dest } });
        S.quotes = r.quotes; S.quoteRoute = r.route; S.selectedQuote = null; S.preview = null;
        renderQuotes(r);
        showScreen('screen-quote');
        toast('Calculamos o preço de novo. Confira e confirme.', 'ok');
      } catch { showScreen('screen-home'); }
      return;
    }
    if (e.code === 'cupom_invalido') { S.coupon = null; renderQuoteCoupon(); return; }   // fica na tela, sem o cupom
    if (e.status === 410 || e.status === 409) showScreen('screen-home');
  });
}

/* ================= corrida ativa ================= */
function bindRide() {
  $('#btn-cancel-ride').onclick = async () => {
    if (!S.activeRide) return;
    const ok = await confirmModal('Cancelar corrida?',
      'O mototaxista será avisado e o valor pago será estornado.', 'Sim, cancelar', true);
    if (!ok) return;
    await withLoading($('#btn-cancel-ride'), async () => {
      await api(`/api/rides/${S.activeRide.id}/cancel`, {
        method: 'POST', body: { reason: 'Cancelada pelo passageiro no app' },
      });
      toast('Corrida cancelada.');
      S.activeRide = null;
      showScreen('screen-home');
    }).catch(() => { });
  };
  $('#chat-send').onclick = sendChat;
  $('#chat-input').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
}

async function refreshActiveRide() {
  try {
    const { ride, server_time } = await api('/api/rides/active');
    if (server_time) S.serverSkew = server_time - Date.now();
    const prev = S.activeRide;
    S.activeRide = ride;
    if (ride) {
      renderRide();
      if (!prev || ['screen-ride', 'screen-home'].includes(currentScreen())) showScreen('screen-ride');
    } else if (prev) {
      const final = await api(`/api/rides/${prev.id}`).catch(() => null);
      stopPaymentPolling();
      closeConfirmModal();
      if (final?.ride?.status === 'completed' && !final.ride.rated) promptRating(final.ride);
      else if (final?.ride?.status === 'cancelled') {
        toast(final.ride.cancelled_by === 'driver' ? 'O mototaxista cancelou a corrida.'
          : final.ride.cancelled_by === 'sistema' ? `Corrida cancelada: ${final.ride.cancel_reason}`
            : 'Corrida cancelada.', final.ride.cancelled_by === 'sistema' ? 'err' : undefined);
      }
      showScreen('screen-home');
      refreshStats();
    }
    syncScreenMenu();          // o status da corrida muda a tela do submenu
  } catch { /* mantém estado */ }
}
function currentScreen() { return $$('.screen').find(s => !s.hidden)?.id; }

function renderRide() {
  const r = S.activeRide;
  if (!r) return;
  const BANNERS = {
    pending_payment: ['💳', 'Aguardando pagamento',
      r.payment_method === 'pix' ? 'Escaneie o Pix para liberar sua corrida.' : 'Confirmando seu pagamento…', true],
    requested: ['🔎', 'Procurando mototaxista…', 'Avisamos os parceiros próximos. Aguarde um instante.', true],
    accepted: ['🏍️', r.arrived_at ? 'Seu mototaxista chegou!' : 'Mototaxista a caminho!',
      r.eta_s && !r.arrived_at ? `Chegada em aproximadamente ${fmt.dur(r.eta_s)}` : 'Encontre-o no ponto de embarque.', !r.arrived_at],
    in_progress: ['🛣️', 'Corrida em andamento', r.eta_s ? `Chegada ao destino em ~${fmt.dur(r.eta_s)}` : 'Boa viagem!', false],
    awaiting_confirmation: ['✅', 'Confirme sua chegada', 'Seu mototaxista informou que a corrida terminou.', true],
    disputed: ['⚠️', 'Ocorrência em análise', 'Nossa equipe está avaliando o seu relato.', false],
  };
  const [ico, title, sub, pulse] = BANNERS[r.status] || ['ℹ️', r.status, '', false];
  $('#ride-banner').innerHTML =
    `<span class="sico ${pulse ? 'pulse' : ''}">${ico}</span><div><div class="stitle">${title}</div><div class="ssub">${sub}</div></div>`;

  renderPaymentBox(r);

  const dc = $('#ride-driver-card');
  if (r.driver) {
    dc.hidden = false;
    dc.innerHTML = `
      <p class="muted small mb" style="font-weight:700;letter-spacing:.5px">MOTOTAXISTA ${r.status === 'in_progress' ? 'CONDUZINDO VOCÊ' : 'A CAMINHO'}</p>
      <div class="driver-card">
        ${avatarHtml(r.driver.photo, r.driver.name)}
        <div style="flex:1;min-width:0">
          <div style="font-weight:800">${escapeHtml(r.driver.name)}</div>
          <div class="muted small">${escapeHtml([r.driver.moto.brand, r.driver.moto.model].filter(Boolean).join(' '))} · ${escapeHtml(r.driver.moto.color || '')}</div>
          <div style="margin-top:6px"><span class="plate">${escapeHtml(r.driver.moto.plate || '—')}</span></div>
        </div>
        <div class="center">
          <div class="star-sm">★ ${r.driver.rating ?? 'novo'}</div>
          <div class="muted small">${r.driver.rides_count} corridas</div>
        </div>
      </div>
      ${r.driver.loc_stale ? '<p class="muted small mt">📡 Localização do mototaxista desatualizada — pode estar sem sinal.</p>' : ''}`;
  } else dc.hidden = true;

  $('#ride-details').innerHTML = `
    <div class="list-item"><div class="li-main"><div class="li-sub">📍 Embarque</div>
      <div class="li-title">${escapeHtml(r.origin.text)}</div></div></div>
    <div class="list-item"><div class="li-main"><div class="li-sub">🏁 Destino</div>
      <div class="li-title">${escapeHtml(r.dest.text)}</div></div></div>
    <div class="row between mt" style="flex-wrap:wrap">
      <span class="chip soft">${fmt.dist(r.distance_m)}</span>
      <span class="chip soft">${r.discount_cents && !r.price_cents ? '🎟️ Grátis (cupom)' : PAY_PT[r.payment_method]}</span>
      ${r.discount_cents ? `<span class="chip soft" title="Cupom ${escapeHtml(r.coupon_code || '')}">🎟️ −${fmt.money(r.discount_cents)}</span>` : ''}
      <span class="chip yellow">${fmt.money(r.price_cents)}</span>
    </div>
    <div class="mt"><span class="gps-chip">🛰️ GPS</span></div>
    ${['requested', 'accepted', 'in_progress'].includes(r.status)
      ? `<a class="btn btn-navy mt" href="${googleMapsDirUrl(r.dest, r.origin)}" target="_blank" rel="noopener">🗺️ Ver o trajeto no Google Maps</a>` : ''}`;
  setGpsState(S.gps.state, S.gps.state === 'ok' ? `GPS ativo (±${Math.round(S.gps.accuracy || 0)} m)`
    : S.gps.state === 'weak' ? 'Sinal fraco' : 'GPS indisponível');

  renderBoarding(r);
  renderSafety(r);

  $('#ride-chat').hidden = !['accepted', 'in_progress'].includes(r.status);
  if (!$('#ride-chat').hidden) loadChat();
  $('#btn-cancel-ride').hidden = !['pending_payment', 'requested', 'accepted'].includes(r.status);

  if (r.status === 'awaiting_confirmation') openConfirmModal(r); else closeConfirmModal();
  if (r.status === 'pending_payment') startPaymentPolling(); else stopPaymentPolling();

  renderRideMap();
}

/* ---------- segurança durante a corrida ---------- */
/** Emergência (190) e compartilhar os dados da corrida com alguém de confiança. */
function renderSafety(r) {
  const box = $('#ride-safety');
  if (!box) return;
  if (!r.driver || !['accepted', 'in_progress'].includes(r.status)) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="btn btn-danger btn-sm" href="tel:190" aria-label="Ligar para a polícia, 190">🆘 Emergência · 190</a>
      <button class="btn btn-outline btn-sm" id="btn-share-ride">📤 Compartilhar corrida</button>
    </div>
    <p class="muted small mt">Envie a alguém de confiança o nome, a moto, a placa e o trajeto.
      O compartilhamento manda os dados da corrida, não a localização ao vivo.</p>`;
  $('#btn-share-ride').onclick = async () => {
    const d = r.driver;
    const text = `Estou numa corrida VAIRO. Mototaxista: ${d.name}, ${[d.moto.brand, d.moto.model, d.moto.color].filter(Boolean).join(' ')}, `
      + `placa ${d.moto.plate || '—'}. De ${r.origin.text} para ${r.dest.text}. `
      + `${r.started_at ? `Saída às ${fmt.time(r.started_at)}.` : `Pedido às ${fmt.time(r.requested_at)}.`}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Minha corrida VAIRO', text });
      else { await navigator.clipboard.writeText(text); toast('Dados copiados. Cole numa conversa.', 'ok'); }
    } catch (e) {
      if (e?.name !== 'AbortError') toast('Não foi possível compartilhar. Copie os dados da tela.', 'err');
    }
  };
}

/* ---------- confirmação de embarque ---------- */
/**
 * Antes do embarque: o código que o passageiro mostra ao mototaxista e as
 * regras de cancelamento e cobrança. Depois: quando o embarque foi
 * confirmado, que não dá mais para cancelar pelo app, e o caminho para
 * pedir ajuda ou dizer que não embarcou.
 */
function renderBoarding(r) {
  const box = $('#ride-boarding');
  const PAY_HOW = r.discount_cents && !r.price_cents ? 'grátis com o seu cupom'
    : r.payment_method === 'dinheiro'
    ? `pago em dinheiro ao mototaxista`
    : `já pago por ${PAY_PT[r.payment_method]}`;

  if (r.status === 'accepted' && r.boarding_code) {
    box.hidden = false;
    box.innerHTML = `
      <h3>🔑 Código de embarque</h3>
      <div class="boarding-code" aria-label="Código ${r.boarding_code.split('').join(' ')}">${escapeHtml(r.boarding_code)}</div>
      <p class="muted small center">Mostre ou diga este código ao mototaxista <b>só quando estiver com ele, junto da moto</b>.
        É com ele que o mototaxista confirma que você embarcou.</p>
      ${r.boarding_locked_until ? `<p class="warn-text small mt">⚠️ O código foi digitado errado várias vezes.
        Confira se o mototaxista é mesmo o da placa ${escapeHtml(r.driver?.moto?.plate || 'informada')}.</p>` : ''}
      <details class="rules mt" open>
        <summary>Regras de cancelamento e cobrança</summary>
        <ul>
          <li><b>Antes do embarque</b> você pode cancelar pelo app, sem custo. O que já foi pago é estornado.</li>
          <li>Se o mototaxista desistir antes do embarque, procuramos outro, sem custo para você.</li>
          <li><b>Quando o mototaxista digita o seu código</b>, o embarque é confirmado e a viagem começa.
            A partir daí a corrida <b>não pode mais ser cancelada pelo app</b> e vale o valor combinado:
            <b>${fmt.money(r.price_cents)}</b>, ${PAY_HOW}.</li>
          <li>Se houver algum problema depois do embarque, ou se ele foi confirmado sem você ter embarcado,
            toque em <b>"Não embarquei"</b> ou fale com o suporte. Cada caso é analisado pela equipe
            e, se for o caso, o valor é devolvido.</li>
        </ul>
      </details>`;
    return;
  }

  if (r.boarding_confirmed_at && ['in_progress', 'awaiting_confirmation', 'disputed'].includes(r.status)) {
    const contested = r.issue?.kind === 'nao_embarquei' && ['aberta', 'em_analise'].includes(r.issue.status);
    box.hidden = false;
    box.innerHTML = `
      <h3>✅ Embarque confirmado</h3>
      <p class="muted small">${r.boarding_method === 'central' ? 'Confirmado pela central' : 'Confirmado pelo mototaxista com o seu código'} em
        <b>${fmt.date(r.boarding_confirmed_at)} às ${fmt.time(r.boarding_confirmed_at)}</b>.</p>
      <p class="small mt">A corrida não pode mais ser cancelada pelo app. Para pedir ajuda ou
        contestar a cobrança, fale com o suporte.</p>
      ${contested
        ? `<p class="small mt"><span class="pill yellow">em análise</span> Você informou que não embarcou.
            A equipe vai analisar o caso e entrar em contato.</p>`
        : ''}
      <div class="row mt" style="gap:8px;flex-wrap:wrap">
        <button class="btn btn-outline btn-sm" id="btn-board-support">🛟 Falar com o suporte</button>
        ${contested ? '' : '<button class="btn btn-outline btn-sm" id="btn-not-boarded">Não embarquei</button>'}
      </div>`;
    $('#btn-board-support').onclick = () => openSupportAbout(r);
    const nb = $('#btn-not-boarded');
    if (nb) nb.onclick = () => openNotBoardedModal(r);
    return;
  }
  box.hidden = true;
}

/** Abre o atendimento já com o assunto da corrida. */
function openSupportAbout(r) {
  showScreen('screen-profile');
  const f = $('#form-support');
  if (!f) return;
  f.subject.value = `Corrida de ${fmt.date(r.requested_at)} — ${r.origin.text}`.slice(0, 150);
  f.subject.dataset.typed = '1';
  f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  f.body.focus();
}

/** "Não embarquei": registra para análise. Não acusa ninguém nem decide nada sozinho. */
function openNotBoardedModal(r) {
  const m = openModal(`
    <h3>Não embarquei</h3>
    <p class="muted mb">O embarque desta corrida foi confirmado com o seu código, mas você diz que não embarcou.
      Vamos registrar para a equipe analisar o horário, o local e o trajeto da corrida.
      Isso não acusa ninguém. Se a análise mostrar que você tem razão, o valor é devolvido.</p>
    <div class="field"><textarea class="input" id="nb-desc" maxlength="1000"
      placeholder="Conte o que aconteceu (ex.: passei o código por mensagem, o mototaxista foi embora)"></textarea></div>
    <button class="btn btn-danger" data-send>Enviar para análise</button>
    <button class="btn btn-outline mt" data-cancel>Voltar</button>`);
  $('[data-cancel]', m).onclick = () => m.close();
  $('[data-send]', m).onclick = () => withLoading($('[data-send]', m), async () => {
    await api(`/api/rides/${r.id}/issue`, {
      method: 'POST', body: { kind: 'nao_embarquei', description: $('#nb-desc', m).value },
    });
    m.close();
    toast('Registrado. A equipe vai analisar e falar com você.', 'ok');
    await refreshActiveRide();
  });
}

/* ---------- pagamento ---------- */
function renderPaymentBox(r) {
  const box = $('#ride-payment');
  const p = r.payment;
  if (!p || r.status !== 'pending_payment') { box.hidden = true; return; }
  box.hidden = false;

  if (p.method === 'pix') {
    box.innerHTML = `
      ${p.test_mode ? '<div class="testbar">🧪 MODO DE TESTE — nenhum valor real será cobrado</div>' : ''}
      <h2>Pague com Pix para liberar a corrida</h2>
      <div class="pix-box">
        ${p.pix_qr_base64
        ? `<img src="data:image/png;base64,${p.pix_qr_base64}" alt="QR Code Pix">`
        : `<div class="qr-placeholder muted small">${p.test_mode
          ? '🧪 QR de teste<br>(sem valor real)'
          : 'QR Code indisponível<br>use o código abaixo'}</div>`}
        <div class="pix-code" id="pix-code">${escapeHtml(p.pix_qr_code || '')}</div>
        <button class="btn btn-outline btn-sm mt" id="btn-copy-pix">📋 Copiar código Pix</button>
      </div>
      <p class="muted small center mt">Assim que o pagamento cair, procuramos seu mototaxista automaticamente.
      ${p.pix_expires_at ? `<br>Expira às ${fmt.time(p.pix_expires_at)}.` : ''}</p>
      ${p.test_mode ? '<button class="btn btn-navy mt" id="btn-test-pay">Simular aprovação (modo de teste)</button>' : ''}`;
    $('#btn-copy-pix').onclick = async () => {
      try {
        await navigator.clipboard.writeText(p.pix_qr_code || '');
        toast('Código Pix copiado!', 'ok');
      } catch { toast('Copie o código manualmente.', 'err'); }
    };
  } else {
    box.innerHTML = `
      ${p.test_mode ? '<div class="testbar">🧪 MODO DE TESTE — nenhum valor real será cobrado</div>' : ''}
      <h2>Confirmando o pagamento</h2>
      <div class="spinner mt mb"></div>
      <p class="muted small center">Status: <b>${escapeHtml(p.status)}</b>
      ${p.failure_reason ? `<br>${escapeHtml(p.failure_reason)}` : ''}</p>
      ${p.test_mode ? '<button class="btn btn-navy mt" id="btn-test-pay">Simular aprovação (modo de teste)</button>' : ''}`;
  }

  const tp = $('#btn-test-pay');
  if (tp) tp.onclick = () => withLoading(tp, async () => {
    await api(`/api/rides/${r.id}/payment/test-approve`, { method: 'POST' });
    await refreshActiveRide();
  }, { okMsg: 'Pagamento de teste aprovado.' });
}

function startPaymentPolling() {
  if (S.payTimer) return;
  S.payTimer = setInterval(async () => {
    if (!S.activeRide) { stopPaymentPolling(); return; }
    try {
      const r = await api(`/api/rides/${S.activeRide.id}/payment`);
      if (r.ride_status !== 'pending_payment') { stopPaymentPolling(); refreshActiveRide(); }
    } catch { /* tenta de novo */ }
  }, 4000);
}
function stopPaymentPolling() { clearInterval(S.payTimer); S.payTimer = null; }

/* ---------- confirmação da conclusão (contagem do servidor) ---------- */
let confirmModalRef = null;
function openConfirmModal(r) {
  if (confirmModalRef) return;
  const total = Math.max(1000, (r.auto_confirm_at || 0) - (r.completion_requested_at || 0));
  confirmModalRef = openModal(`
    <h3>Seu mototaxista informou que a corrida foi concluída</h3>
    <p class="muted mb">Confirme se você chegou ao destino.</p>
    <div class="confirm-ring" id="cf-ring"><span id="cf-num">5</span></div>
    <p class="muted small center mb">Sem resposta, confirmamos automaticamente.</p>
    <button class="btn btn-green btn-lg" data-ok>Confirmar chegada ✓</button>
    <button class="btn btn-outline mt" data-issue>Informar um problema</button>`,
    { onClose: () => { confirmModalRef = null; clearInterval(S.confirmTimer); } });

  const tick = () => {
    const left = (r.auto_confirm_at || 0) - (Date.now() + S.serverSkew);
    const ring = $('#cf-ring', confirmModalRef);
    const num = $('#cf-num', confirmModalRef);
    if (!ring || !num) return;
    ring.style.setProperty('--p', Math.max(0, Math.min(1, left / total)));
    num.textContent = Math.max(0, Math.ceil(left / 1000));
    if (left <= 0) { clearInterval(S.confirmTimer); num.textContent = '✓'; }
  };
  tick();
  S.confirmTimer = setInterval(tick, 100);

  $('[data-ok]', confirmModalRef).onclick = () =>
    withLoading($('[data-ok]', confirmModalRef), async () => {
      await api(`/api/rides/${r.id}/confirm`, { method: 'POST' });
      closeConfirmModal();
      await refreshActiveRide();
    });
  $('[data-issue]', confirmModalRef).onclick = () => { closeConfirmModal(); openIssueModal(r); };
}
function closeConfirmModal() {
  clearInterval(S.confirmTimer);
  confirmModalRef?.close();
  confirmModalRef = null;
}

function openIssueModal(r) {
  const KINDS = [
    ...(r.boarding_confirmed_at ? [['nao_embarquei', 'Não embarquei']] : []),
    ['nao_cheguei_ao_destino', 'Não cheguei ao destino'],
    ['corrida_nao_realizada', 'A corrida não aconteceu'],
    ['cobranca_incorreta', 'Valor cobrado errado'],
    ['conduta_do_mototaxista', 'Problema de conduta'],
    ['seguranca', 'Me senti inseguro(a)'],
    ['outro', 'Outro motivo'],
  ];
  let kind = null;
  const m = openModal(`
    <h3>Informar um problema</h3>
    <p class="muted mb">Sua corrida fica em análise e o pagamento não é liberado até resolvermos.</p>
    <div id="issue-kinds">${KINDS.map(([k, l]) =>
    `<button class="btn btn-outline mb" data-k="${k}" style="text-align:left">${l}</button>`).join('')}</div>
    <div class="field"><textarea class="input" id="issue-desc" maxlength="1000"
      placeholder="Conte o que aconteceu (opcional)"></textarea></div>
    <button class="btn btn-danger" data-send disabled>Enviar para análise</button>`);
  $$('[data-k]', m).forEach(b => b.onclick = () => {
    $$('[data-k]', m).forEach(x => x.classList.remove('btn-navy'));
    b.classList.add('btn-navy');
    kind = b.dataset.k;
    $('[data-send]', m).disabled = false;
  });
  $('[data-send]', m).onclick = () => withLoading($('[data-send]', m), async () => {
    await api(`/api/rides/${r.id}/issue`, {
      method: 'POST', body: { kind, description: $('#issue-desc', m).value },
    });
    m.close();
    toast('Ocorrência registrada. Nossa equipe vai analisar.', 'ok');
    await refreshActiveRide();
  });
}

function renderRideMap() {
  const r = S.activeRide;
  setTimeout(() => {
    if (!S.maps.ride) {
      S.maps.ride = makeMap('map-ride', { lat: r.origin.lat, lng: r.origin.lng }, 14);
      addMapTools('map-ride', S.maps.ride, false);
      addFollowButton();
    }
    const map = S.maps.ride;
    if (!map) return;
    S.rideLayers.forEach(l => l.remove()); S.rideLayers = [];
    map.invalidateSize();        // a tela acabou de aparecer: mede antes de enquadrar
    S.rideLayers.push(placeMarker(map, r.origin.lat, r.origin.lng, MARK.origin, 'Embarque'));
    S.rideLayers.push(placeMarker(map, r.dest.lat, r.dest.lng, MARK.dest, 'Destino'));
    if (r.route_geojson) {
      const line = drawRoute(map, r.route_geojson);
      S.rideLayers.push(line);
      map.fitBounds(line.getBounds(), { padding: [30, 30] });
    }
    if (r.driver?.last_lat != null && ['accepted', 'in_progress'].includes(r.status)) {
      S.driverMarker = placeMarker(map, r.driver.last_lat, r.driver.last_lng, MARK.moto, 'Mototaxista');
      S.rideLayers.push(S.driverMarker);
      S.driverPos = { lat: r.driver.last_lat, lng: r.driver.last_lng, at: (r.driver.last_loc_at || 0) - (S.serverSkew || 0) };
    } else { S.driverMarker = null; S.driverPos = null; }
    checkDriverStale();
    if (S.gps.lat != null) drawMeOnMaps(S.gps.lat, S.gps.lng, S.gps.accuracy || 30);
  }, 80);
}

function onDriverLocation(d) {
  if (!S.activeRide || d.ride_id !== S.activeRide.id) return;
  S.driverPos = { lat: d.lat, lng: d.lng, at: Date.now() };
  if (S.maps.ride) {
    if (S.driverMarker) moveMarkerSmooth(S.driverMarker, d.lat, d.lng);
    else { S.driverMarker = placeMarker(S.maps.ride, d.lat, d.lng, MARK.moto, 'Mototaxista'); S.rideLayers.push(S.driverMarker); }
    if (S.followDriver) S.maps.ride.setView([d.lat, d.lng]);
  }
  checkDriverStale();
  updateDriverDistance();
  if (d.eta_s != null && S.activeRide.status !== 'requested') {
    const sub = $('#ride-banner .ssub');
    if (sub && !S.activeRide.arrived_at) {
      const dist = d.remaining_m != null ? ` · ${fmt.dist(d.remaining_m)}` : '';
      sub.textContent = S.activeRide.status === 'in_progress'
        ? `Chegada ao destino em ~${fmt.dur(d.eta_s)}${dist}`
        : `Chegada em aproximadamente ${fmt.dur(d.eta_s)}${dist}`;
    }
  }
}

/** Botão "seguir o mototaxista": o mapa acompanha a moto a cada atualização. */
function addFollowButton() {
  const tools = document.querySelector('#map-ride .map-tools');
  if (!tools || tools.querySelector('[data-follow]')) return;
  const b = document.createElement('button');
  b.type = 'button'; b.dataset.follow = '1'; b.textContent = '🏍️';
  b.title = 'Acompanhar o mototaxista'; b.setAttribute('aria-label', 'Acompanhar o mototaxista no mapa');
  b.setAttribute('aria-pressed', 'false');
  b.onclick = () => {
    S.followDriver = !S.followDriver;
    b.classList.toggle('on', S.followDriver);
    b.setAttribute('aria-pressed', String(S.followDriver));
    if (S.followDriver && S.driverPos) S.maps.ride?.setView([S.driverPos.lat, S.driverPos.lng], 16);
    else if (S.followDriver) toast('Ainda sem a posição do mototaxista.');
  };
  tools.prepend(b);
}

/** Posição velha nunca aparece como atual: marca e avisa depois de 45 s sem notícia. */
function checkDriverStale() {
  const el = S.driverMarker?._google?.div || S.driverMarker?._mapbox?.getElement?.() || S.driverMarker?.getElement?.();
  const age = S.driverPos ? Date.now() - S.driverPos.at : Infinity;
  const stale = !!S.driverPos && age > 45_000;
  el?.querySelector?.('.vmoto')?.classList.toggle('stale', stale);
  const chip = $('#driver-loc-chip');
  if (chip) {
    const r = S.activeRide;
    const show = r && ['accepted', 'in_progress'].includes(r.status) && r.driver;
    chip.hidden = !show;
    if (show) chip.textContent = !S.driverPos ? '📡 Aguardando a localização do mototaxista…'
      : stale ? `⚠️ Localização do mototaxista desatualizada (há ${fmt.dur(Math.round(age / 1000))})`
        : '🟢 Localização do mototaxista ao vivo';
  }
}
setInterval(() => { if (S.activeRide) checkDriverStale(); }, 10_000);

/** Distância (em linha reta) entre você e o mototaxista, enquanto ele vem buscar. */
function updateDriverDistance() {
  const el = $('#driver-dist-chip');
  if (!el) return;
  const r = S.activeRide;
  const ok = r && r.status === 'accepted' && S.driverPos && S.gps.lat != null && Date.now() - S.gps.at < 60_000;
  el.hidden = !ok;
  if (ok) el.textContent = `📏 Você está a ${fmt.dist(haversineClient(S.gps.lat, S.gps.lng, S.driverPos.lat, S.driverPos.lng))} do mototaxista (linha reta)`;
}

/* ---------- chat ---------- */
async function loadChat() {
  if (!S.activeRide) return;
  try {
    const { messages } = await api(`/api/rides/${S.activeRide.id}/messages`);
    $('#chat-box').innerHTML = messages.map(m =>
      `<div class="chat-msg ${m.sender_id === S.user.id ? 'me' : 'other'}">${escapeHtml(m.body)}</div>`).join('');
    $('#chat-box').scrollTop = 1e6;
  } catch { }
}
async function sendChat() {
  const input = $('#chat-input');
  const body = input.value.trim();
  if (!body || !S.activeRide) return;
  input.value = '';
  try {
    await api(`/api/rides/${S.activeRide.id}/messages`, { method: 'POST', body: { body } });
    loadChat();
  } catch (e) { toast(e.message, 'err'); }
}
function onChatMessage(m) {
  if (S.activeRide && m.ride_id === S.activeRide.id) { loadChat(); toast(`💬 ${m.sender_name}: ${m.body}`); }
}

/* ---------- avaliação detalhada ---------- */
let ratingModalFor = null;
function promptRating(ride) {
  // SSE e refresh manual podem chegar juntos: uma avaliação por corrida
  if (ratingModalFor === ride.id) return;
  ratingModalFor = ride.id;
  const CRITERIA = [
    ['atendimento', 'Atendimento'],
    ['pontualidade', 'Pontualidade'],
    ['educacao', 'Educação'],
    ['seguranca', 'Segurança na corrida'],
  ];
  const scores = {};
  let stars = 0;
  const m = openModal(`
    <h3>Como foi sua experiência com o mototaxista?</h3>
    <p class="muted small mb">${escapeHtml(ride.driver?.name || 'Mototaxista')} · ${fmt.money(ride.price_cents)}</p>
    <div class="stars mb" id="rate-stars">${[1, 2, 3, 4, 5].map(i => `<button data-s="${i}">⭐</button>`).join('')}</div>
    <div class="mb">${CRITERIA.map(([k, l]) => `
      <div class="rate-row">
        <span class="rl">${l}</span>
        <span class="rate-stars" data-c="${k}">${[1, 2, 3, 4, 5].map(i => `<button data-v="${i}">★</button>`).join('')}</span>
      </div>`).join('')}</div>
    <div class="field"><textarea class="input" id="rate-comment" maxlength="500"
      placeholder="Comentário (opcional)"></textarea></div>
    <button class="btn btn-primary" id="rate-send" disabled>Enviar avaliação</button>
    <button class="btn btn-outline mt" id="rate-issue">Tive um problema nesta corrida</button>
    <button class="btn btn-outline mt" id="rate-skip">Agora não</button>`,
    { onClose: () => { ratingModalFor = null; } });

  $$('#rate-stars button', m).forEach(b => b.onclick = () => {
    stars = Number(b.dataset.s);
    $$('#rate-stars button', m).forEach(x => x.classList.toggle('on', Number(x.dataset.s) <= stars));
    $('#rate-send', m).disabled = false;
  });
  $$('.rate-stars[data-c]', m).forEach(group => {
    $$('button', group).forEach(b => b.onclick = () => {
      const v = Number(b.dataset.v);
      scores[group.dataset.c] = v;
      $$('button', group).forEach(x => x.classList.toggle('on', Number(x.dataset.v) <= v));
    });
  });
  $('#rate-send', m).onclick = () => withLoading($('#rate-send', m), async () => {
    await api(`/api/rides/${ride.id}/rate`, {
      method: 'POST',
      body: { stars, comment: $('#rate-comment', m).value, ...scores },
    });
    m.close();
    loadHistory();
  }, { okMsg: 'Avaliação enviada. Obrigado! ⭐' });
  $('#rate-issue', m).onclick = () => { m.close(); openIssueModal(ride); };
  $('#rate-skip', m).onclick = () => m.close();
}

/* ================= histórico ================= */
async function loadHistory() {
  const box = $('#history-list');
  box.innerHTML = '<div class="spinner"></div>';
  try {
    const { rides } = await api('/api/rides');
    if (!rides.length) {
      box.innerHTML = '<div class="empty"><div class="eico">🛵</div>Você ainda não fez nenhuma corrida.<br>Peça a primeira na tela inicial!</div>';
      return;
    }
    box.innerHTML = rides.map(r => `
      <div class="list-item">
        <div class="li-main">
          <div class="li-title">${escapeHtml(r.origin.text)} → ${escapeHtml(r.dest.text)}</div>
          <div class="li-sub">${fmt.dt(r.requested_at)} · ${fmt.dist(r.distance_m)} · ${fmt.money(r.price_cents)}
            · ${PAY_PT[r.payment_method]}${r.payment?.test_mode ? ' <span class="pill yellow">teste</span>' : ''}</div>
        </div>
        <div class="center">
          <span class="pill ${STATUS_PILL[r.status] || 'gray'}">${STATUS_PT[r.status] || r.status}</span>
          ${r.status === 'completed' && !r.rated ? `<br><button class="btn btn-outline btn-sm mt" data-rate="${r.id}">Avaliar ⭐</button>` : ''}
          ${r.rated ? `<div class="star-sm">★ ${r.rated}</div>` : ''}
          ${r.issue ? `<div class="pill yellow">ocorrência ${escapeHtml(r.issue.status)}</div>` : ''}
        </div>
      </div>`).join('');
    $$('[data-rate]', box).forEach(b => b.onclick = () => {
      promptRating(rides.find(r => r.id === b.dataset.rate));
    });
  } catch (e) {
    box.innerHTML = `<div class="empty"><div class="eico">⚠️</div>${escapeHtml(e.message)}</div>`;
  }
}

/* ================= perfil ================= */
function bindProfile() {
  $('#form-profile').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withLoading(e.target.querySelector('button[type=submit]'), async () => {
      await api('/api/me', { method: 'PATCH', body: { name: f.get('name'), phone: f.get('phone') } });
      S.user.name = f.get('name'); S.user.phone = f.get('phone');
      fillProfile();
    }, { okMsg: 'Perfil atualizado!' }).catch(() => { });
  };
  $('#form-support').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withLoading(e.target.querySelector('button[type=submit]'), async () => {
      await api('/api/support', { method: 'POST', body: { subject: f.get('subject'), body: f.get('body') } });
      e.target.reset(); loadSupport();
    }, { okMsg: 'Mensagem enviada ao suporte!' }).catch(() => { });
  };
  $('#btn-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => { });
    location.reload();
  };
}
function fillProfile() {
  if (!S.user) return;
  if (!S.paintPhoto) S.paintPhoto = bindProfilePhoto({ root: $('#profile-photo'), getUser: () => S.user, maxMb: () => S.config?.photo_max_mb || 5 });
  else S.paintPhoto();
  $('#profile-name').textContent = S.user.name;
  $('#profile-email').textContent = S.user.email;
  $('#form-profile [name=name]').value = S.user.name;
  $('#form-profile [name=phone]').value = S.user.phone || '';
}
async function loadSupport() {
  try {
    const { messages, replies } = await api('/api/support');
    $('#support-list').innerHTML = messages.length ? messages.map(msg => {
      const reps = replies.filter(r => r.message_id === msg.id);
      return `<div class="list-item"><div class="li-main">
        <div class="li-title">${escapeHtml(msg.subject)} <span class="pill ${msg.status === 'respondido' ? 'green' : 'gray'}">${msg.status}</span></div>
        <div class="li-sub">${escapeHtml(msg.body)}</div>
        ${reps.map(r => `<div class="li-sub mt" style="color:var(--green)">↳ Suporte: ${escapeHtml(r.body)}</div>`).join('')}
      </div></div>`;
    }).join('') : '';
  } catch { }
}


/* ================= cupons ================= */
/** Desconto do cupom num preço (mesma conta do servidor; o servidor confere). */
function couponDiscount(c, price) {
  if (!c) return 0;
  let d = c.kind === 'percentual' ? Math.floor(price * (c.percent || 0) / 100)
    : c.kind === 'valor' ? (c.amount_cents || 0) : price;
  if (c.kind !== 'valor' && c.max_discount_cents) d = Math.min(d, c.max_discount_cents);
  if (c.min_price_cents && price < c.min_price_cents) return 0;
  return Math.max(0, Math.min(d, price));
}
const priceWithCoupon = price => price - couponDiscount(S.coupon, price);

async function loadCoupons() {
  const box = $('#coupon-list');
  if (!box) return;
  bindCoupons();
  try {
    const { coupons } = await api('/api/coupons');
    S.coupons = coupons;
    box.innerHTML = coupons.length ? coupons.map(c => `
      <div class="list-item">
        <span style="font-size:1.2rem">🎟️</span>
        <div class="li-main">
          <div class="li-title">${escapeHtml(c.code)} · ${escapeHtml(c.label)}</div>
          <div class="li-sub">${c.description ? escapeHtml(c.description) + ' · ' : ''}${c.usable
            ? `<span style="color:var(--green)">pronto para usar</span>${c.ends_at ? ` · até ${fmt.dt(c.ends_at)}` : ''}`
            : escapeHtml(c.problem || 'indisponível')}</div>
        </div>
        <button class="btn btn-outline btn-sm" data-coupon-del="${c.id}" aria-label="Remover cupom" style="width:auto">✕</button>
      </div>`).join('') : '<p class="muted small">Nenhum cupom ainda.</p>';
    $$('[data-coupon-del]').forEach(b => b.onclick = async () => {
      await api(`/api/coupons/${encodeURIComponent(b.dataset.couponDel)}`, { method: 'DELETE' }).catch(() => { });
      if (S.coupon?.id === b.dataset.couponDel) S.coupon = null;
      loadCoupons();
    });
  } catch (e) { box.innerHTML = `<p class="muted small">${escapeHtml(e.message)}</p>`; }
}

function bindCoupons() {
  const f = $('#form-coupon');
  if (!f || f.dataset.bound) return;
  f.dataset.bound = '1';
  f.onsubmit = async e => {
    e.preventDefault();
    const code = f.code.value.trim();
    if (!code) return;
    await withLoading(f.querySelector('button'), async () => {
      const r = await api('/api/coupons', { method: 'POST', body: { code } });
      f.code.value = '';
      if (r.referral) { toast(r.message, 'ok'); S.coupon = undefined; loadCoupons(); return; }
      S.coupon = r.coupon;
      toast(`Cupom ${r.coupon.code} adicionado: ${r.coupon.label}.`, 'ok');
      loadCoupons();
    }).catch(() => { });
  };
}

/** Escolha do cupom na tela de confirmar a corrida. */
async function renderQuoteCoupon() {
  const box = $('#quote-coupon');
  if (!box) return;
  try { S.coupons = (await api('/api/coupons')).coupons; } catch { S.coupons = S.coupons || []; }
  const usable = (S.coupons || []).filter(c => c.usable);
  if (S.coupon && !usable.some(c => c.id === S.coupon.id)) S.coupon = null;
  if (S.coupon === undefined) S.coupon = usable[0] || null;     // primeira vez: o cupom mais recente
  box.innerHTML = `
    <div class="field" style="margin:0">
      <label for="coupon-select">🎟️ Cupom de desconto</label>
      <div class="row" style="gap:6px">
        <select class="input" id="coupon-select" style="flex:1">
          <option value="">Sem cupom</option>
          ${usable.map(c => `<option value="${c.id}" ${S.coupon?.id === c.id ? 'selected' : ''}>${escapeHtml(c.code)} — ${escapeHtml(c.label)}</option>`).join('')}
        </select>
        <button class="btn btn-outline btn-sm" type="button" id="coupon-add-quick" style="width:auto">+ Código</button>
      </div>
      <p class="muted small" id="coupon-note" style="margin-top:4px"></p>
    </div>`;
  $('#coupon-select').onchange = e => {
    S.coupon = usable.find(c => c.id === e.target.value) || null;
    applyCouponToCards();
  };
  $('#coupon-add-quick').onclick = () => {
    const m = openModal(`
      <h3>🎟️ Adicionar cupom</h3>
      <form data-cf>
        <div class="field"><input class="input" name="code" placeholder="Código do cupom" maxlength="20"
          autocomplete="off" style="text-transform:uppercase" aria-label="Código do cupom" required></div>
        <button class="btn btn-primary" type="submit">Aplicar</button>
        <button class="btn btn-outline mt" type="button" data-no>Voltar</button>
      </form>`);
    const f = $('[data-cf]', m);
    $('[data-no]', m).onclick = () => m.close();
    setTimeout(() => f.code.focus(), 50);
    f.onsubmit = async e => {
      e.preventDefault();
      await withLoading(f.querySelector('button[type=submit]'), async () => {
        const r = await api('/api/coupons', { method: 'POST', body: { code: f.code.value } });
        m.close();
        if (r.referral) { toast(r.message, 'ok'); S.coupon = undefined; renderQuoteCoupon(); return; }
        S.coupon = r.coupon;
        toast(`Cupom ${r.coupon.code} aplicado: ${r.coupon.label}.`, 'ok');
        renderQuoteCoupon();
      }).catch(() => { });
    };
  };
  applyCouponToCards();
}

/** Mostra o preço com o desconto em cada categoria e no botão. */
function applyCouponToCards() {
  (S.quotes || []).forEach(q => {
    const el = document.querySelector(`#quote-cards .cat-card[data-id="${q.id}"] .cprice`);
    if (!el) return;
    const d = couponDiscount(S.coupon, q.price_cents);
    el.innerHTML = d ? `<s class="muted small">${fmt.money(q.price_cents)}</s> ${fmt.money(q.price_cents - d)}` : fmt.money(q.price_cents);
  });
  const note = $('#coupon-note');
  if (note) {
    const q = S.selectedQuote || (S.quotes || [])[0];
    const d = q ? couponDiscount(S.coupon, q.price_cents) : 0;
    note.textContent = !S.coupon ? '' : d
      ? `Desconto de ${fmt.money(d)}${q && d >= q.price_cents ? ' — corrida grátis!' : ''}`
      : (S.coupon.min_price_cents ? `Vale para corridas a partir de ${fmt.money(S.coupon.min_price_cents)}.` : '');
  }
  updateRequestButton();
}


/* ================= indique um amigo ================= */
async function loadReferral() {
  const card = $('#referral-card');
  if (!card) return;
  try {
    const d = await api('/api/referral');
    if (!d.enabled || !d.code) { card.hidden = true; return; }
    card.hidden = false;
    $('#referral-code').textContent = d.code;
    $('#referral-how').innerHTML = `Mande seu código para um amigo. Ele digita em <b>Perfil → Cupons</b>`
      + (d.friend_cents ? ` e ganha <b>${fmt.money(d.friend_cents)}</b> na primeira corrida` : '')
      + `. Quando ele fizer a primeira corrida, <b>você ganha uma corrida grátis até ${fmt.money(d.reward_cents)}</b>. 🎁`;
    const msg = `Bora de VAIRO! 🏍️ Baixe o app ${location.origin} e use meu código *${d.code}* em Perfil → Cupons`
      + (d.friend_cents ? ` para ganhar ${fmt.money(d.friend_cents)} de desconto na primeira corrida.` : '.');
    $('#referral-share').href = `https://wa.me/?text=${encodeURIComponent(msg)}`;
    $('#referral-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(msg); toast('Mensagem copiada. É só colar para o seu amigo!', 'ok'); }
      catch { toast(d.code, 'ok'); }
    };
    const ST = { pendente: '⏳ esperando a 1ª corrida', premiada: '🎁 você ganhou a corrida grátis', cancelada: '✕ cancelada' };
    $('#referral-list').innerHTML = d.friends.length
      ? `<div class="muted small mb">Amigos que usaram seu código:</div>` + d.friends.map(f => `
        <div class="list-item"><span>👤</span><div class="li-main"><div class="li-title">${escapeHtml(f.name || 'Amigo')}</div>
          <div class="li-sub">${ST[f.status] || f.status}</div></div></div>`).join('')
      : '<p class="muted small">Nenhum amigo usou seu código ainda.</p>';
  } catch { card.hidden = true; }
}
