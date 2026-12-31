import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { api, resetMock } from './integration.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const dir = readFileSync('testdir', 'utf8');
const TOKEN_KEY = 'qr-sync:github-pat';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const sender = await browser.newPage({ viewport: { width: 1350, height: 820 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const out = [];
  for (const page of [phone, sender]) {
    page.on('pageerror', (e) => {
      console.error(e);
      out.push(e.message);
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('CONSOLE', msg.text().slice(0, 220));
    });
    await page.route('https://**/*', (route) =>
      route.request().url() === 'https://local.test/'
        ? route.fulfill({ path: resolve('site/index.html'), contentType: 'text/html' })
        : route.abort(),
    );
  }
  await sender.goto(pathToFileURL(dir + '/send.html').href);
  await sender.waitForTimeout(450);
  console.log(
    await sender
      .locator('main')
      .innerText()
      .then((t) => t.slice(0, 450)),
  );
  await sender.screenshot({ path: 'test-send.png' });
  await phone.addInitScript(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1080;
    window.ctx = canvas.getContext('2d');
    window.ctx.imageSmoothingEnabled = false;
    navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(30);
    window.showFrame = async (src) => {
      const img = document.createElement('canvas');
      img.width = img.height = src.width;
      img
        .getContext('2d')
        .putImageData(new ImageData(new Uint8ClampedArray(src.data), src.width), 0, 0);
      window.ctx.fillStyle = 'white';
      window.ctx.fillRect(0, 0, 1080, 1080);
      window.ctx.drawImage(img, 72, 72, 936, 936);
    };
  });
  let writes = 0;
  await phone.route('https://api.github.com/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    assert.equal(req.headers()['authorization'], 'Bearer MOCK-TOKEN');
    assert(url.pathname.startsWith('/repos/example/demo'));
    const path = url.pathname.slice('/repos/example/demo'.length) + url.search;
    const payload = req.postDataJSON();
    if (payload) writes++;
    let status = 200,
      json;
    try {
      json = await api(path, payload, req.method());
    } catch (e) {
      if (!e.status) throw e;
      status = e.status;
      json = { message: e.message };
    }
    await route.fulfill({ status, json, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  async function scanPackage() {
    await phone.goto('https://local.test/');
    await phone.click('#start', { timeout: 3000 });
    for (let i = 0; i < 45; i++) {
      const url = await sender
        .locator('#qr')
        .evaluate((c) => ({
          width: c.width,
          data: Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data),
        }));
      await phone.evaluate((src) => window.showFrame(src), url);
      await phone.waitForTimeout(180);
      if (await phone.locator('#review').isVisible()) break;
      if (i % 10 === 1) console.log(await phone.locator('main').innerText());
    }
    console.log(await phone.locator('main').innerText());
  }
  await scanPackage();
  await phone.screenshot({ path: 'test-phone.png' });
  await phone.screenshot({ path: 'test-review.png' });
  assert.equal(await phone.locator('#repo').textContent(), 'example/demo');
  assert.equal(
    await phone.locator('#checksum').textContent(),
    await sender.locator('#checksum').textContent(),
  );
  // Verify toggle persists across reload and switches the check button label.
  await phone.uncheck('#verify-changes');
  assert.equal(await phone.evaluate((k) => localStorage.getItem(k), 'qr-sync:verify-changes'), '0');
  assert.equal(await phone.textContent('#check'), 'Собрать изменения');
  await phone.reload();
  await phone.waitForLoadState('load');
  assert.equal(await phone.isChecked('#verify-changes'), false);
  assert.equal(await phone.textContent('#check'), 'Собрать изменения');
  await phone.evaluate(() => {
    const el = document.getElementById('verify-changes');
    el.checked = true;
    el.dispatchEvent(new Event('change'));
  });
  assert.equal(await phone.evaluate((k) => localStorage.getItem(k), 'qr-sync:verify-changes'), '1');
  assert.equal(await phone.isChecked('#verify-changes'), true);
  console.log('Verify toggle persisted across reload');
  await scanPackage();
  await phone.fill('#token', 'MOCK-TOKEN');
  await phone.check('#remember');
  await phone.click('#check');
  await phone.locator('#confirm').waitFor({ timeout: 5000 });
  assert.equal(writes, 0);
  assert.equal(await phone.evaluate((k) => localStorage.getItem(k), TOKEN_KEY), 'MOCK-TOKEN');
  assert(await phone.locator('#publish').isDisabled());
  await phone.check('#consent');
  await phone.click('#publish');
  await phone.locator('#done').waitFor({ timeout: 5000 });
  assert.equal(
    await phone.locator('#link').getAttribute('href'),
    'https://github.com/example/demo/pull/14',
  );
  console.log('Test PR passed with confirmation and mock API');
  // Saved token survives a reload (masked prefill), then the button removes it.
  await phone.goto('https://local.test/');
  await phone.waitForSelector('#saved-token-box');
  const restored = await phone.evaluate(() => ({
    token: document.getElementById('token').value,
    remember: document.getElementById('remember').checked,
    disabled: document.getElementById('delete-token').disabled,
  }));
  assert.deepEqual(restored, { token: 'MOCK-TOKEN', remember: true, disabled: false });
  await phone.click('#delete-token');
  assert.equal(await phone.evaluate((k) => localStorage.getItem(k), TOKEN_KEY), null);
  const cleared = await phone.evaluate(() => ({
    token: document.getElementById('token').value,
    remember: document.getElementById('remember').checked,
    boxHidden: document.getElementById('saved-token-box').hidden,
  }));
  assert.deepEqual(cleared, { token: '', remember: false, boxHidden: true });
  console.log('Saved token restored after reload and deleted by button');
  // Direct publish: same package, mode chosen on the phone page.
  resetMock();
  await scanPackage();
  await phone.fill('#token', 'MOCK-TOKEN');
  await phone.click('#check');
  await phone.locator('#confirm').waitFor({ timeout: 5000 });
  await phone.check('#mode-direct');
  assert.equal(await phone.textContent('#publish'), 'Залить напрямую в main');
  await phone.check('#consent');
  await phone.click('#publish');
  await phone.locator('#done').waitFor({ timeout: 5000 });
  assert.equal(await phone.locator('#link').isHidden(), true);
  assert((await phone.locator('#result').textContent()).includes('напрямую в main'));
  console.log('Direct push passed with mock API');
  assert.equal(out.length, 0);
} finally {
  await browser.close();
}
