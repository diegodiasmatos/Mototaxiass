const { chromium } = require('playwright');
const fs = require('fs');
const B = 'http://localhost:4396', OUT = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TAPCSS = `.tap-dot{position:fixed;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%;background:rgba(231,255,0,.35);border:3px solid rgba(231,255,0,.95);pointer-events:none;z-index:99999;animation:tapd .6s ease-out forwards}@keyframes tapd{from{transform:scale(.35);opacity:1}to{transform:scale(1.3);opacity:0}}#screenbar,#install-btn,.testbar,#quote-testbar,.push-ask{display:none!important}`;
const INIT = `try{sessionStorage.setItem('vairo-android-app','1');Object.defineProperty(Notification,'permission',{get:()=>'default'})}catch(e){};addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(TAPCSS)};document.head.appendChild(s)});document.addEventListener('pointerdown',e=>{const d=document.createElement('div');d.className='tap-dot';d.style.left=e.clientX+'px';d.style.top=e.clientY+'px';document.body.appendChild(d);setTimeout(()=>d.remove(),700)},true)`;
async function recorder(page, name) {
  const dir = `${OUT}/${name}`; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page); const frames = [];
  cdp.on('Page.screencastFrame', async f => { const i = frames.length; frames.push(f.metadata.timestamp);
    fs.writeFileSync(`${dir}/f${String(i).padStart(5, '0')}.jpg`, Buffer.from(f.data, 'base64')); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1080, maxHeight: 2400, everyNthFrame: 1 });
  return async () => { await cdp.send('Page.stopScreencast'); await sleep(300); const t0 = frames[0];
    fs.writeFileSync(`${dir}/clip.js`, `window.CLIPS=window.CLIPS||{};CLIPS[${JSON.stringify(name)}]={dir:${JSON.stringify(name)},ts:${JSON.stringify(frames.map(t => +(t - t0).toFixed(3)))}};`);
    console.log(name, frames.length, 'quadros', (frames.at(-1) - t0).toFixed(1), 's'); };
}
async function tap(p, sel) { const bx = await p.locator(sel).first().boundingBox(); const x = bx.x + bx.width / 2, y = bx.y + bx.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await sleep(90); await p.mouse.up(); }
(async () => {
  const b = await chromium.launch();
  const phone = { viewport: { width: 412, height: 860 }, deviceScaleFactor: 2.5, isMobile: true, locale: 'pt-BR',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
    permissions: ['geolocation'], geolocation: { latitude: -24.4156, longitude: -53.5216, accuracy: 8 } };
  const cp = await b.newContext(phone); await cp.addInitScript(INIT); const p = await cp.newPage();
  const cd = await b.newContext(phone); const d = await cd.newPage();
  await p.request.post(B + '/api/auth/login', { data: { email: 'bia@n2.test', password: 'senha12345' } });
  await d.request.post(B + '/api/auth/login', { data: { email: 'carlos@n2.test', password: 'senha12345' } });
  await d.request.post(B + '/api/driver/online', { data: { online: true } });
  await d.request.post(B + '/api/driver/location', { data: { lat: -24.4150, lng: -53.5210, accuracy_m: 8 } });
  // limpa avisos antigos: todas lidas
  await p.request.post(B + '/api/notifications/read', { data: { all: true } });
  const q = await (await p.request.post(B + '/api/quotes', { data: { origin: { lat: -24.4156, lng: -53.5216, text: 'Rua Polônia, Jardim Europa' }, dest: { lat: -24.4044, lng: -53.502, text: 'Rua Rui Barbosa, 500' } } })).json();
  const rr = await (await p.request.post(B + '/api/rides', { data: { quote_id: q.quotes[0].id, payment_method: 'dinheiro' } })).json();
  await p.goto(B + '/passageiro'); await sleep(4000);
  await p.evaluate(() => { document.querySelectorAll('.modal-backdrop').forEach(m => m.close()); document.querySelectorAll('#vbanners,.toast').forEach(x => x.remove()); });
  await sleep(500);
  // R1: o aviso chega com o app aberto e abre a corrida
  let stop = await recorder(p, 'N1_aviso'); await sleep(1800);
  await d.request.post(B + `/api/driver/rides/${rr.ride.id}/accept`); await sleep(3200);
  await tap(p, '#vbanners .vbanner .vb-txt'); await sleep(2400);
  await stop();
  // R2: Perfil → Notificações → Ativar notificações
  await p.evaluate(() => document.querySelectorAll('#vbanners,.toast').forEach(x => x.remove()));
  stop = await recorder(p, 'N2_ativar'); await sleep(1000);
  await tap(p, '#bottomnav [data-screen="screen-profile"]'); await sleep(1600);
  await p.evaluate(() => document.querySelector('#notif-status').closest('.card').scrollIntoView({ behavior: 'smooth', block: 'center' })); await sleep(2200);
  const box = await p.locator('#notif-status [data-enable-push]').boundingBox();
  console.log('botao', JSON.stringify(box));
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await sleep(90);
  // não solta o clique: a janela de permissão é do próprio celular (não gravável aqui)
  await p.evaluate(() => {}); await sleep(900);
  await stop();
  await p.request.post(B + `/api/rides/${rr.ride.id}/cancel`, { data: { reason: 'demo' } });
  await b.close();
})().catch(e => { console.error('FALHOU', e.message.split('\n')[0]); process.exit(1); });
