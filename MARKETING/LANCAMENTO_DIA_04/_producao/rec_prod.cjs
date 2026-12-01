const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2], B = 'https://assis-mototaxi.fly.dev';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TAPCSS = `.tap-dot{position:fixed;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%;background:rgba(231,255,0,.35);border:3px solid rgba(231,255,0,.95);pointer-events:none;z-index:99999;animation:tapd .6s ease-out forwards}
@keyframes tapd{from{transform:scale(.35);opacity:1}to{transform:scale(1.3);opacity:0}}`;
const TAP = `addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(TAPCSS)};document.head.appendChild(s)});document.addEventListener('pointerdown',e=>{const d=document.createElement('div');d.className='tap-dot';d.style.left=e.clientX+'px';d.style.top=e.clientY+'px';document.body.appendChild(d);setTimeout(()=>d.remove(),700)},true)`;
async function recorder(page, name) {
  const dir = `${OUT}/${name}`; fs.mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', async f => {
    const i = frames.length; frames.push(f.metadata.timestamp);
    fs.writeFileSync(`${dir}/f${String(i).padStart(5, '0')}.jpg`, Buffer.from(f.data, 'base64'));
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: 1080, maxHeight: 2400, everyNthFrame: 1 });
  return async () => {
    await cdp.send('Page.stopScreencast'); await sleep(300);
    const t0 = frames[0];
    fs.writeFileSync(`${dir}/clip.js`, `window.CLIPS=window.CLIPS||{};CLIPS[${JSON.stringify(name)}]={dir:${JSON.stringify(name)},ts:${JSON.stringify(frames.map(t => +(t - t0).toFixed(3)))}};`);
    console.log(name, frames.length, 'quadros', (frames.at(-1) - t0).toFixed(1), 's');
  };
}
// toque com o dedo virtual (mostra o círculo e clica)
async function tap(p, sel) { const bx = await p.locator(sel).first().boundingBox(); const x = bx.x + bx.width / 2, y = bx.y + bx.height / 2; await p.mouse.move(x, y); await p.mouse.down(); await sleep(90); await p.mouse.up(); }
(async () => {
  const b = await chromium.launch();
  const phone = { viewport: { width: 412, height: 860 }, deviceScaleFactor: 2.5, isMobile: true, hasTouch: false, locale: 'pt-BR',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' };
  const c = await b.newContext(phone); await c.addInitScript(TAP); const p = await c.newPage();
  // aquece o cache (o vídeo mostra a página já carregando rápido, como num 4G bom)
  await p.goto(B + '/'); await sleep(2500); await p.goto(B + '/baixar'); await sleep(2000); await p.goto('about:blank');

  // R1: entra no site e vai para "Instalar o app"
  let stop = await recorder(p, 'R1_site');
  await p.goto(B + '/'); await sleep(2600);
  await p.mouse.wheel(0, 380); await sleep(1600);
  await p.mouse.wheel(0, -380); await sleep(1200);
  await tap(p, 'a.hero-btn[href="/baixar"]'); await sleep(2600);
  await p.evaluate(() => document.querySelectorAll('.modal-backdrop').forEach(m => m.close()));
  await sleep(600);
  await tap(p, '#dl-install'); await sleep(3200);
  await stop();

  // R2: com o app aberto pelo ícone (tela cheia): início e área do passageiro
  // como o app instalado: o navegador informa display-mode standalone
  // (o mesmo caminho do código usado pelo app instalado: isStandalone() verdadeiro)
  await p.goto(B + '/'); await p.evaluate(() => sessionStorage.setItem('vairo-android-app', '1'));
  await p.goto(B + '/'); await sleep(1500);
  console.log('modo app?', await p.evaluate(() => isStandalone()));
  stop = await recorder(p, 'R2_app');
  await p.goto(B + '/'); await sleep(2400);
  await tap(p, 'a.hero-btn[href="/passageiro"]'); await sleep(3000);
  await stop();
  await b.close();
})().catch(e => { console.error('FALHOU', e.message.split('\n')[0]); process.exit(1); });
