import { Receiver, unpack, decoder } from './protocol.mjs';
import { client, prepare, publish } from './github.mjs';
const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'qr-sync:github-pat';
const VERIFY_KEY = 'qr-sync:verify-changes';
function readVerify() {
  try {
    return localStorage.getItem(VERIFY_KEY) !== '0';
  } catch {
    return true;
  }
}
function writeVerify(on) {
  try {
    localStorage.setItem(VERIFY_KEY, on ? '1' : '0');
  } catch {}
}
function syncVerifyBtn() {
  $('check').textContent = $('verify-changes').checked
    ? 'Проверить изменения'
    : 'Собрать изменения';
}
function readSavedToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
function writeSavedToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    return true;
  } catch {
    return false;
  }
}
function removeSavedToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {}
}
function syncTokenUi() {
  const saved = Boolean(readSavedToken());
  $('saved-token-box').hidden = !saved;
  $('delete-token').disabled = !saved;
}
function restoreSavedToken() {
  const saved = readSavedToken();
  if (!saved) return;
  $('token').value = saved;
  $('remember').checked = true;
  syncTokenUi();
}
restoreSavedToken();
$('verify-changes').checked = readVerify();
syncVerifyBtn();
$('verify-changes').onchange = () => {
  writeVerify($('verify-changes').checked);
  syncVerifyBtn();
};
const video = document.querySelector('video'),
  canvas = document.createElement('canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
const rx = new Receiver();
let stream,
  worker,
  pkg,
  plan,
  api,
  waiting = false,
  complete = false;
const report = (txt) => ($('status').textContent = txt);
const error = (e) => {
  $('error').textContent = e.message || String(e);
  $('error').scrollIntoView({ block: 'nearest' });
};
function stop() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  worker?.terminate();
  worker = null;
  waiting = false;
  $('view').hidden = true;
  $('start').textContent = 'Включить камеру';
  $('state').textContent = 'Камера выключена';
}
function details(parent, title, desc) {
  const el = document.createElement('details'),
    s = document.createElement('summary');
  s.textContent = title;
  el.append(s);
  el.ontoggle = () => {
    if (!el.open || el.childElementCount > 1) return;
    const p = document.createElement('pre');
    p.textContent = desc();
    el.append(p);
  };
  parent.append(el);
}
function showPackage() {
  $('intro').hidden = $('scan').hidden = true;
  $('review').hidden = false;
  $('repo').textContent = pkg.repo;
  $('route').textContent =
    pkg.local +
    ' → ' +
    pkg.base +
    '\n' +
    pkg.commit.slice(0, 8) +
    '..' +
    pkg.commits.at(-1).id.slice(0, 8);
  $('info').textContent =
    'Коммитов · ' +
    pkg.commits.length +
    '    Изменений · ' +
    pkg.commits.reduce((n, c) => n + c.files.length, 0);
  $('checksum').textContent = pkg.digest.slice(0, 16);
  for (const c of pkg.commits)
    details($('history'), c.id.slice(0, 7) + '  ' + c.message.split('\n')[0], () =>
      [
        c.message,
        c.author.name + ' <' + c.author.email + '>',
        c.author.date,
        ...c.files.map(
          (f) => (f.size < 0 ? 'Удалить' : f.old ? 'Изменить' : 'Добавить') + '  ' + f.path,
        ),
      ].join('\n'),
    );
  window.scrollTo(0, 0);
}
async function consume(blocks) {
  if (complete) return;
  for (const b of blocks) {
    if (!rx.push(b)) continue;
    const frac = rx.got / rx.count;
    $('progress').hidden = false;
    $('progress').value = frac;
    $('percent').textContent = Math.floor(frac * 100) + '%';
    $('state').textContent = 'Принято ' + rx.got + ' из ' + rx.count;
    $('hint').textContent = 'Пропущенные части восстановятся из следующих кадров.';
    if (rx.got === rx.count) {
      complete = true;
      stop();
      $('start').disabled = true;
      try {
        pkg = await unpack(rx.data);
        showPackage();
      } catch (e) {
        error(e);
      }
      break;
    }
  }
}
function capture() {
  if (!stream || !worker) return;
  const n = Math.min(video.videoWidth, video.videoHeight);
  if (n && !waiting) {
    const w = Math.min(860, n);
    if (canvas.width !== w) canvas.width = canvas.height = w;
    ctx.drawImage(video, (video.videoWidth - n) / 2, (video.videoHeight - n) / 2, n, n, 0, 0, w, w);
    const image = ctx.getImageData(0, 0, w, w).data;
    waiting = true;
    worker.postMessage({ image, width: w }, [image.buffer]);
  }
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(capture);
  else requestAnimationFrame(capture);
}
$('start').onclick = async () => {
  if (stream) {
    stop();
    return;
  }
  $('error').textContent = '';
  $('start').disabled = true;
  try {
    if (!isSecureContext || !navigator.mediaDevices)
      throw Error('Для камеры откройте сайт по HTTPS в Safari или Chrome.');
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
    const uri = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    worker = new Worker(uri);
    URL.revokeObjectURL(uri);
    worker.onmessage = (e) => {
      waiting = false;
      consume(e.data);
    };
    worker.onerror = () => {
      stop();
      error(Error('Ошибка декодирования. Перезапустите камеру.'));
    };
    $('view').hidden = false;
    $('clear').hidden = false;
    video.srcObject = stream;
    await video.play();
    $('state').textContent = 'Поиск QR';
    $('start').textContent = 'Остановить камеру';
    capture();
  } catch (e) {
    stop();
    error(e);
  } finally {
    $('start').disabled = false;
  }
};
function preview(f) {
  if (!f.data) return 'Этот файл будет удалён.';
  let text;
  try {
    text = decoder.decode(f.data.subarray(0, 24000), { stream: true });
  } catch {}
  return typeof text !== 'string' || text.includes('\0')
    ? 'Двоичный файл · ' + f.data.length + ' Б · ' + f.id
    : text + (f.data.length > 24000 ? '\n… Показано начало файла' : '');
}
const direct = () => $('mode-direct').checked;
function syncMode() {
  if (!plan) return;
  $('mode-base').textContent = plan.base;
  const prefix =
    (plan.verified === false ? 'Проверка изменений пропущена по вашему выбору. ' : '') +
    (plan.visibility === 'public' ? 'Публичный репозиторий. ' : '');
  if (direct()) {
    $('publish').textContent = 'Залить напрямую в ' + plan.base;
    $('notice').textContent =
      prefix +
      'Коммиты сразу попадут в ветку ' +
      plan.base +
      ', без ревью и без pull request' +
      (plan.base === plan.defaultBranch
        ? '. Это дефолтная ветка: изменения сразу станут основными.'
        : '') +
      ' Будут отправлены и промежуточные версии файлов. Могут запуститься GitHub Actions.';
    $('consent-text').textContent =
      'Код совпадает. Я проверил репозиторий, все коммиты и разрешаю их прямую заливку в ' +
      plan.base +
      ' без PR.';
    $('publish-hint').textContent =
      'Ветка будет обновлена напрямую. Откатить можно только отдельным коммитом.';
  } else {
    $('publish').textContent = 'Создать pull request';
    $('notice').textContent =
      prefix +
      'Ветка ' +
      plan.branch +
      ' → ' +
      plan.base +
      '. Будут отправлены и промежуточные версии файлов. Могут запуститься GitHub Actions.';
    $('consent-text').textContent =
      'Код совпадает. Я проверил репозиторий, все коммиты и разрешаю их публикацию.';
    $('publish-hint').textContent =
      'Будет создана отдельная ветка. Слияние выполняется вручную в GitHub.';
  }
  $('notice').className = 'warning';
}
function review() {
  $('login').hidden = true;
  $('confirm').hidden = false;
  $('title').textContent = plan.title;
  $('visibility').textContent = plan.repo + ' · ' + plan.visibility;
  details($('description'), 'Описание PR и исходные SHA', () => plan.body);
  syncMode();
  for (const c of plan.steps) {
    const b = document.createElement('strong');
    b.textContent = c.source.slice(0, 8) + ' · ' + c.message.split('\n')[0];
    $('files').append(b);
    for (const f of c.changes)
      details($('files'), f.action + ' · ' + f.path + (f.mode === '100755' ? ' (+x)' : ''), () =>
        preview(f),
      );
  }
  $('confirm').scrollIntoView();
}
async function perform(btn, fn) {
  btn.disabled = true;
  $('error').textContent = '';
  $('clear').disabled = true;
  try {
    await fn();
  } catch (e) {
    error(e);
  } finally {
    btn.disabled = false;
    $('clear').disabled = false;
    report('');
  }
}
$('check').onclick = () =>
  perform($('check'), async () => {
    report('Чтение базовой ветки…');
    const token = $('token').value.trim();
    const remember = $('remember').checked;
    const candidate = client(pkg.repo, token);
    $('token').value = '';
    plan = await prepare(pkg, candidate, report, $('verify-changes').checked);
    api = candidate;
    if (remember) {
      if (!writeSavedToken(token))
        error(Error('Проверка пройдена, но токен не удалось сохранить в localStorage.'));
    } else removeSavedToken();
    syncTokenUi();
    review();
  });
$('delete-token').onclick = () => {
  removeSavedToken();
  $('token').value = '';
  $('remember').checked = false;
  api = null;
  plan = null;
  syncTokenUi();
  report('Сохранённый токен удалён.');
};
$('consent').onchange = () => ($('publish').disabled = !$('consent').checked);
const onModeChange = () => {
  // Текст consent меняется вместе с режимом — прежнее подтверждение не
  // переносится на другой режим.
  $('consent').checked = false;
  $('publish').disabled = true;
  syncMode();
};
$('mode-pr').onchange = onModeChange;
$('mode-direct').onchange = onModeChange;
$('publish').onclick = () =>
  perform($('publish'), async () => {
    if (!$('consent').checked) return;
    const mode = direct();
    $('consent').disabled = true;
    try {
      const result = await publish(plan, api, report, mode);
      api = null;
      if (mode) {
        $('result').textContent = plan.repo + ' · залито напрямую в ' + plan.base;
        $('link').hidden = true;
      } else {
        $('result').textContent = plan.repo + ' · PR #' + result;
        $('link').hidden = false;
        $('link').href = 'https://github.com/' + plan.repo + '/pull/' + result;
      }
      $('done').hidden = false;
      $('review').hidden = true;
      window.scrollTo(0, 0);
    } catch (e) {
      $('consent').disabled = false;
      throw Error(
        e.message +
          (plan.created ? ' Ветка ' + plan.branch + ' уже создана. Можно повторить запрос.' : ''),
      );
    }
  });
$('clear').onclick = () => {
  stop();
  $('token').value = '';
  location.reload();
};
window.addEventListener('pagehide', () => {
  stop();
  api = null;
  $('token').value = '';
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
