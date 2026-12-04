const { chromium } = require('playwright');
const B = 'http://localhost:4396', OUT = process.argv[2], PUB = process.argv[3];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HIDE = `#screenbar,#install-btn,.testbar,#quote-testbar,.push-ask,#vbanners,.toast{display:none!important}`;
(async () => {
  const b = await chromium.launch();
  const phone = { viewport: { width: 412, height: 892 }, deviceScaleFactor: 2.5, isMobile: true, locale: 'pt-BR',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    permissions: ['geolocation'], geolocation: { latitude: -24.4150, longitude: -53.5210, accuracy: 8 } };
  const c = await b.newContext(phone); await c.addInitScript(() => { try { sessionStorage.setItem('vairo-android-app', '1'); } catch { } });
  const d = await c.newPage();
  await d.request.post(B + '/api/auth/login', { data: { email: 'carlos@n2.test', password: 'senha12345' } });
  await d.request.post(B + '/api/driver/online', { data: { online: true } });
  await d.request.post(B + '/api/driver/location', { data: { lat: -24.4150, lng: -53.5210, accuracy_m: 8 } });
  await d.goto(B + '/motorista'); await sleep(3500); await d.addStyleTag({ content: HIDE });
  await d.evaluate(() => document.querySelectorAll('.modal-backdrop').forEach(m => m.close())); await sleep(400);
  await d.screenshot({ path: OUT + '/m_painel.png' });
  const e = await (await b.newContext(phone)).newPage();
  await e.goto(B + '/empresa'); await sleep(2500); await e.addStyleTag({ content: HIDE });
  await e.screenshot({ path: OUT + '/e_empresa.png' });
  // mapa real da cidade (OpenStreetMap), grande, para o movimento de câmera
  const m = await (await b.newContext({ viewport: { width: 1600, height: 2400 }, deviceScaleFactor: 1 })).newPage();
  await m.setContent(`<html><head><link rel="stylesheet" href="file://${PUB}/vendor/leaflet/leaflet.css"><style>html,body,#m{margin:0;width:100%;height:100%}</style></head>
    <body><div id="m"></div><script src="file://${PUB}/vendor/leaflet/leaflet.js"></script><script>
    const map=L.map('m',{zoomControl:false,attributionControl:true}).setView([-24.4105,-53.5185],15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);</script></body></html>`);
  await sleep(6000);
  await m.screenshot({ path: OUT + '/cidade_mapa.png' });
  await b.close();
})().catch(e => { console.error('FALHOU', e.message.split('\n')[0]); process.exit(1); });
