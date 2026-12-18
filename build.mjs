import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
mkdirSync('site', {recursive:true});
const read = (f) => readFileSync(f, 'utf8');
const bundle = async (name, define = {}) =>
  (
    await build({
      entryPoints: ['src/' + name + '.mjs'],
      bundle: true,
      minify: true,
      platform: 'browser',
      format: 'iife',
      target: 'es2022',
      write: false,
      define,
    })
  ).outputFiles[0].text;
const worker = await bundle('worker');
for (const name of ['send', 'receive']) {
  const recv = name === 'receive';
  const js = await bundle(name, recv ? { WORKER_SOURCE: JSON.stringify(worker) } : {});
  const hash = createHash('sha256').update(js).digest('base64');
  const licenses = (recv ? ['jsqr/LICENSE'] : ['qrcode/license', 'dijkstrajs/LICENSE.md'])
    .map((f) => read('node_modules/' + f))
    .join('\n');
  const page = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; worker-src blob:; style-src 'unsafe-inline'; media-src blob:; connect-src ${recv ? 'https://api.github.com' : "'none'"}; base-uri 'none'; form-action 'none'">
<title>QR Sync · ${recv ? 'Приём' : 'Передача'}</title><style>${read('src/style.css')}</style></head>
<body class="${recv ? 'receiver' : 'sender'}"><header><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="5" r="3"/><circle cx="6" cy="19" r="3"/><path d="M6 8v8M11 6h4a4 4 0 0 1 4 4v6m-5-2 5 5 5-5"/></svg><b>QR Sync</b><span>${recv ? '02 / Приём' : '01 / Передача'}</span></header>
<main>${read('src/' + name + '.html')}</main><script>${js}</script><!--\n${licenses.replaceAll('--', '—')}\n--></body></html>`;
  writeFileSync(recv ? 'site/index.html' : 'sender.html', page);
}
