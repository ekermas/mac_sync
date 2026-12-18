import qr from 'qrcode/lib/core/qrcode.js';
import { unpack, packets, sizes } from './protocol.mjs';
const $ = (id) => document.getElementById(id);
const canvas = $('qr'),
  ctx = canvas.getContext('2d', { alpha: false });
async function init() {
  const wire = Uint8Array.from(atob($('wire').textContent), (c) => c.charCodeAt(0));
  $('wire').remove();
  const m = await unpack(wire);
  $('repo').textContent = m.repo;
  $('route').textContent =
    m.local + ' → ' + m.base + '\n' + m.commit.slice(0, 8) + '..' + m.commits.at(-1).id.slice(0, 8);
  $('summary').textContent =
    'Коммитов · ' + m.commits.length + '   /   ' + wire.length.toLocaleString('ru') + ' Б';
  $('checksum').textContent = m.digest.slice(0, 16);
  for (const c of m.commits) {
    const p = document.createElement('pre');
    p.textContent =
      c.id.slice(0, 7) +
      ' ' +
      c.message.trim() +
      '\n' +
      c.files.map((f) => (f.size < 0 ? '− ' : f.old ? '~ ' : '+ ') + f.path).join('\n');
    $('history').append(p);
  }
  let queue,
    index,
    timer,
    paused = false,
    mask = 0;
  function draw() {
    const layers = [];
    for (let i = 0; i < ($('mono').checked ? 1 : 3); i++) {
      const b = queue.next().value;
      layers.push(
        qr.create([{ data: b, mode: 'byte' }], {
          version: [18, 25, 27][index],
          maskPattern: mask++ % 8,
          errorCorrectionLevel: index === 2 ? 'L' : 'M',
        }).modules,
      );
    }
    const n = layers[0].size,
      N = n + 10;
    if (canvas.width !== N) canvas.width = canvas.height = N;
    const img = ctx.createImageData(N, N);
    img.data.fill(255);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        for (let c = 0; c < 3; c++)
          if ((layers[c] || layers[0]).data[y * n + x]) img.data[((y + 5) * N + x + 5) * 4 + c] = 0;
    ctx.putImageData(img, 0, 0);
  }
  function start() {
    clearInterval(timer);
    if (!paused) {
      draw();
      timer = setInterval(draw, 1000 / Number($('fps').value));
    }
  }
  function reset() {
    index = Number($('profile').value);
    queue = packets(wire, sizes[index]);
    start();
    if (paused) draw();
  }
  $('profile').onchange = reset;
  $('mono').onchange = start;
  $('fps').onchange = start;
  $('expand').onclick = () => $('screen').requestFullscreen();
  $('pause').onclick = () => {
    paused = !paused;
    $('pause').textContent = paused ? 'Продолжить' : 'Пауза';
    start();
  };
  reset();
}
init().catch((e) => ($('error').textContent = e.message));
