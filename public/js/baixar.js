/* Página /baixar: instalar a VAIRO pelo site (PWA) enquanto não está na Google Play. */
(() => {
  const URL_BAIXAR = `${location.origin}/baixar`;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const isSamsung = /SamsungBrowser/.test(ua);
  // navegadores embutidos (Instagram, Facebook, TikTok…): não instalam apps de site
  const inApp = /Instagram|FBAN|FBAV|FB_IAB|Line\/|TikTok|musical_ly|LinkedInApp|Snapchat|WhatsApp|Telegram|Kwai|Pinterest|Threads|BytedanceWebview/i.test(ua)
    || (isAndroid && /; wv\)/.test(ua));
  // navegadores que não instalam (ou instalam com outro caminho): pede o Chrome / o Safari
  const iosOther = isIOS && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  const androidOther = isAndroid && !isSamsung && /MiuiBrowser|XiaoMi|UCBrowser|OPR\/|Opera|HeyTapBrowser|OppoBrowser|VivoBrowser|HuaweiBrowser|YaBrowser|DuckDuckGo|Firefox/i.test(ua);

  $('#dl-logo').innerHTML = LOGO_MARK;
  trackOnce('baixar_visita');

  // ----- abas do passo a passo (abre a do aparelho de quem está vendo) -----
  const tabs = $$('.dl-tabs [data-tab]');
  const pick = id => {
    tabs.forEach(t => { const on = t.dataset.tab === id; t.classList.toggle('on', on); t.setAttribute('aria-selected', String(on)); });
    $$('.dl-how [data-pane]').forEach(p => { p.hidden = p.dataset.pane !== id; });
  };
  tabs.forEach(t => { t.onclick = () => pick(t.dataset.tab); });
  pick(isIOS ? 'iphone' : isSamsung ? 'samsung' : 'android');

  const showInstalled = () => { $('#dl-cta').hidden = true; $('#dl-installed').hidden = false; };

  // ----- já instalado / dentro de outro app -----
  if (isStandalone()) showInstalled();
  // Chrome do iPhone instala (iOS 16.4+): não precisa de alerta, o guia mostra o caminho
  if (!inApp && ((iosOther && !/CriOS/.test(ua)) || androidOther)) {
    const box = $('#dl-inapp');
    box.hidden = false;
    box.querySelector('b').textContent = iosOther ? 'No iPhone, instale pelo Safari' : 'Para instalar, abra no Chrome';
    box.querySelector('p').innerHTML = iosOther
      ? 'Este navegador não instala apps de site no iPhone. Copie o link e abra no <b>Safari</b> (ou no <b>Chrome</b>).'
      : 'Este navegador não instala apps de site. Abra este link no <b>Google Chrome</b> e toque em <b>“Instalar o app”</b>.';
    if (androidOther) {
      const a = $('#dl-open-chrome');
      a.hidden = false;
      a.href = `intent://${location.host}/baixar#Intent;scheme=https;package=com.android.chrome;end`;
    }
  }
  if (inApp) {
    $('#dl-inapp').hidden = false;
    if (isAndroid) {
      const a = $('#dl-open-chrome');
      a.hidden = false;
      a.href = `intent://${location.host}/baixar#Intent;scheme=https;package=com.android.chrome;end`;
    }
  }

  // ----- botão principal -----
  $('#dl-install').onclick = async () => {
    trackOnce('instalar_toque');
    // iPhone: guia visual com seta para o botão do navegador (inclui Instagram/WhatsApp e Chrome)
    if (isIOS) { showIosInstallGuide(); return; }
    if (inApp) { $('#dl-inapp').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (typeof _installPrompt !== 'undefined' && _installPrompt) {
      const ev = _installPrompt;
      ev.prompt();
      const { outcome } = await ev.userChoice;
      _installPrompt = null;
      trackOnce(outcome === 'accepted' ? 'convite_aceito' : 'convite_recusado');
      if (outcome === 'accepted') showInstalled();
      return;
    }
    // sem o convite automático (iPhone, Samsung Internet, ou o Chrome ainda não liberou): passo a passo
    const how = $('.dl-how');
    how.scrollIntoView({ behavior: 'smooth', block: 'start' });
    how.classList.add('flash');
    setTimeout(() => how.classList.remove('flash'), 1600);
  };
  window.addEventListener('appinstalled', showInstalled);
  $('#dl-ios-guide').onclick = () => showIosInstallGuide();

  // ----- compartilhar -----
  const msg = 'Instale a VAIRO, corridas de moto em Assis Chateaubriand com preço na hora:';
  $('#dl-wa').href = `https://wa.me/?text=${encodeURIComponent(`${msg} ${URL_BAIXAR}`)}`;
  $('#dl-copy-top').onclick = async () => {
    try { await navigator.clipboard.writeText(URL_BAIXAR); toast('Link copiado! Cole no navegador.', 'ok'); }
    catch { toast(URL_BAIXAR); }
  };
  $('#dl-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(URL_BAIXAR); toast('Link copiado!', 'ok'); }
    catch { toast(URL_BAIXAR); }
  };
  const share = $('#dl-share');
  if (navigator.share) {
    share.onclick = () => navigator.share({ title: 'VAIRO', text: msg, url: URL_BAIXAR }).catch(() => { });
  } else share.hidden = true;
  $('#dl-link').textContent = URL_BAIXAR.replace(/^https?:\/\//, '');

  // ----- preço real (tarifa vigente) -----
  api('/api/public/fares').then(f => {
    const e = f.fares.find(x => x.category === 'economica') || f.fares[0];
    if (e) $('#dl-price').textContent = `A partir de ${fmt.money(e.base_cents)} (até ${(e.included_m / 1000).toLocaleString('pt-BR')} km)`
      + ` + ${fmt.money(e.per_km_cents)} por km adicional. Você vê o valor antes de confirmar.`;
  }).catch(() => { });
})();
