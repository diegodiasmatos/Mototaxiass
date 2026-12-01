const { chromium } = require('playwright');
const OUT = process.argv[2], B = 'http://localhost:4350';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HIDE = `#screenbar,#install-btn,.testbar,#quote-testbar,.push-ask{display:none!important}`;
(async () => {
  const b = await chromium.launch();
  const phone = { viewport: { width: 412, height: 892 }, deviceScaleFactor: 2.5, isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
    permissions: ['geolocation'], geolocation: { latitude: -24.41450, longitude: -53.52050, accuracy: 8 }, locale: 'pt-BR' };
  const c = await b.newContext(phone); const p = await c.newPage();
  const prep = async () => { await p.addStyleTag({ content: HIDE }); await p.evaluate(() => { document.querySelectorAll('.modal-backdrop').forEach(m => m.close()); document.querySelectorAll('.toast').forEach(t => t.remove()); document.querySelectorAll('.pnote').forEach(n => { if (/teste/i.test(n.textContent)) n.remove(); }); }); };
  await p.request.post(B + '/api/auth/register', { data: { role: 'passenger', name: 'Bia Martins', phone: '44999990041', email: 'bia@demo.vairo', password: 'senha12345', accept_terms: true } });
  await p.request.post(B + '/api/auth/login', { data: { email: 'bia@demo.vairo', password: 'senha12345' } });
  // site público (como no endereço oficial)
  await p.goto(B + '/visao-geral'); await sleep(2500); await prep(); await p.screenshot({ path: `${OUT}/s_inicio.png` });
  await p.goto(B + '/baixar'); await sleep(2500); await prep(); await p.screenshot({ path: `${OUT}/s_baixar.png` });
  await p.goto(B + '/passageiro'); await sleep(4000); await prep();
  await p.click('#btn-mylocation'); await sleep(3500); await prep();
  await p.screenshot({ path: `${OUT}/p_home.png` });
  await p.click('#in-dest'); await p.type('#in-dest', 'Jardim Paraná', { delay: 60 }); await sleep(2200);
  await p.locator('#ac-dest button[data-i]').first().click(); await sleep(600);
  if (await p.locator('.map-hint [data-asis]').count()) await p.locator('.map-hint [data-asis]').click();
  await sleep(4000); await prep(); await p.screenshot({ path: `${OUT}/p_rota.png` });
  await p.click('#btn-quote'); await sleep(3000); await prep();
  await p.locator('#quote-cards .cat-card').first().click(); await sleep(800); await prep();
  await p.screenshot({ path: `${OUT}/p_preco.png` });
  await b.close();
})().catch(e => { console.error('FALHOU', e.message.split('\n')[0]); process.exit(1); });
