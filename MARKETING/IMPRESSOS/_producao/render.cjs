const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch({ args: ['--allow-file-access-from-files'] });
  for (const [file, w, h, out] of [['nota_verso.html', 1724, 839, 'nota_verso.png'], ['cartao.html', 1134, 661, 'cartao_frente.png']]) {
    const p = await (await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 })).newPage();
    await p.goto('file://' + path.resolve(__dirname, file)); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
    await p.screenshot({ path: path.resolve(__dirname, out) });
    console.log(out, w + '×' + h);
  }
  await b.close();
})();
