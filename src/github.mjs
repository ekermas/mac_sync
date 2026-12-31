import { check, applyPatch, blobId, MAX } from './protocol.mjs';
const enc = encodeURIComponent;
function base64(bytes) {
  let text = '';
  for (let off = 0; off < bytes.length; off += 8192)
    text += String.fromCharCode(...bytes.subarray(off, off + 8192));
  return btoa(text);
}
export function client(repo, token) {
  check(token.trim() && !/\s/.test(token), 'Введите токен GitHub без пробелов');
  return async (route, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch('https://api.github.com/repos/' + repo + route, {
      method,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = Error(
        'GitHub ' +
          res.status +
          ' · ' +
          method +
          ' ' +
          route +
          ' · ' +
          ({
            401: 'Проверьте токен',
            403: 'Недостаточно прав или исчерпан лимит API',
            404: 'Проверьте репозиторий, ветку и права токена',
          }[res.status] ||
            data.message ||
            'Запрос не выполнен'),
      );
      error.status = res.status;
      throw error;
    }
    return data;
  };
}
const ref = (api, name) => api('/git/ref/heads/' + name.split('/').map(enc).join('/'));
async function readBlob(api, id) {
  const json = await api('/git/blobs/' + id);
  check(json.size <= MAX && json.encoding === 'base64', 'Слишком большой исходный файл');
  const bytes = Uint8Array.from(atob(json.content), (c) => c.charCodeAt(0));
  check((await blobId(bytes)) === id, 'Хеш исходного файла не совпал');
  return bytes;
}
const moved = 'Базовая ветка изменилась. Синхронизируйте ноутбук и соберите пакет заново.';
export async function prepare(pkg, api, report = () => {}, verify = true) {
  const repo = await api('');
  check(
    repo.full_name.toLowerCase() === pkg.repo.toLowerCase() && !repo.archived,
    'Репозиторий переименован или архивирован',
  );
  const base = pkg.base || repo.default_branch,
    head = (await ref(api, base)).object.sha;
  check(!pkg.commit || pkg.commit === head, moved);
  const root = (await api('/git/commits/' + head)).tree.sha;
  const cache = new Map();
  async function lookup(path) {
    let tree = root;
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      if (!cache.has(tree)) {
        const dir = await api('/git/trees/' + tree);
        check(!dir.truncated, 'Неполное дерево GitHub');
        cache.set(tree, new Map(dir.tree.map((e) => [e.path, e])));
      }
      const item = cache.get(tree).get(parts[i]);
      if (!item) return null;
      if (i === parts.length - 1) {
        check(
          item.type === 'blob' && ['100644', '100755'].includes(item.mode),
          'Ожидался обычный файл — ' + path,
        );
        return item;
      }
      check(item.type === 'tree', 'Путь проходит через файл — ' + path);
      tree = item.sha;
    }
  }
  const overlay = new Map(),
    steps = [],
    count = pkg.commits.reduce((v, c) => v + c.files.length, 0);
  let oldSize = 0,
    i = 0;
  for (const c of pkg.commits) {
    const changes = [];
    for (const f of c.files) {
      report('Проверка ' + ++i + ' из ' + count);
      const old = overlay.has(f.path) ? overlay.get(f.path) : await lookup(f.path);
      if (verify) check(f.old === (old?.sha ?? null), 'Другая версия файла — ' + f.path);
      if (f.size < 0) {
        check(old, 'Нельзя удалить отсутствующий файл — ' + f.path);
        changes.push({ path: f.path, mode: old.mode, data: null, action: 'Удалить' });
        overlay.set(f.path, null);
        continue;
      }
      if (old && !old.data) {
        oldSize += old.size || 0;
        check(oldSize <= MAX * 4, 'Сумма исходных файлов больше 40 МиБ');
      }
      const before = old ? (old.data ?? (await readBlob(api, old.sha))) : new Uint8Array();
      const data = applyPatch(before, f.data, f.length);
      const id = await blobId(data);
      if (verify) check(id === f.sha, 'Хеш результата не совпал — ' + f.path);
      changes.push({ path: f.path, mode: f.mode, data, id, action: old ? 'Изменить' : 'Добавить' });
      overlay.set(f.path, { mode: f.mode, data, sha: id });
    }
    const person = ({ name, email, date }) => ({ name, email, date });
    steps.push({
      changes,
      expected: c.tree,
      source: c.id,
      message: c.message,
      author: person(c.author),
      committer: person(c.committer),
    });
  }
  check(steps.at(-1).expected !== root, 'Нет итоговых изменений');
  const tip = steps.at(-1).source;
  const branch = 'sync/qr-' + head.slice(0, 10) + '-' + tip.slice(0, 16);
  const title = (
    '[Синхронизация] ' +
    pkg.local +
    ' → ' +
    base +
    ' · ' +
    steps.length +
    ' комм.'
  ).slice(0, 220);
  const body = [
    'Синхронизация локальных коммитов через QR.',
    '',
    'Исходная ветка `' + pkg.local + '`',
    'Базовая ветка `' + base + '` · `' + head + '`',
    '',
    'Исходные SHA в порядке переноса',
    '',
    ...steps.map((c) => '- `' + c.source + '`'),
  ].join('\n');
  return {
    repo: repo.full_name,
    visibility: repo.visibility || (repo.private ? 'private' : 'public'),
    base,
    defaultBranch: repo.default_branch || base,
    verified: verify,
    head,
    root,
    branch,
    steps,
    title,
    body,
  };
}
export async function publish(plan, api, report = () => {}, direct = false) {
  const { head, base, branch, steps, title, body, root, repo } = plan;
  if (!direct) {
    // Прямой режим не смотрит список PR: ему нужен только Contents, а
    // существующий PR не должен маскироваться под успешную заливку.
    const existing = await api('/pulls?state=all&head=' + enc(repo.split('/')[0] + ':' + branch));
    const prior = existing.find(
      (p) => p.head.ref === branch && p.head.repo?.full_name === repo && p.base.ref === base,
    );
    if (prior) {
      check(
        prior.state === 'open' && prior.body === body,
        'Такой пакет уже отправляли. Проверьте PR #' + prior.number,
      );
      const remote = await api('/git/commits/' + prior.head.sha);
      check(remote.tree.sha === steps.at(-1).expected, 'Ветка существующего PR изменилась');
      return prior.number;
    }
    check((await ref(api, base)).object.sha === head, moved);
  }
  // В прямом режиме входная проверка пропускается: проверка перед PATCH
  // отличает «база уже на итоговой вершине» (повтор без записи) от
  // «база на head» (PATCH) и от сдвига чужой историей.
  let parent = head,
    treeSha = root;
  for (const [i, step] of steps.entries()) {
    report('Коммит ' + (i + 1) + ' из ' + steps.length);
    if (!step.commit) {
      const tree = [];
      for (const f of step.changes) {
        let sha = null;
        if (f.data !== null) {
          if (!f.uploaded) {
            const blob = await api('/git/blobs', { encoding: 'base64', content: base64(f.data) });
            check(blob.sha === f.id, 'GitHub вернул другой хеш');
            f.uploaded = true;
          }
          sha = f.id;
        }
        tree.push({ path: f.path, mode: f.mode, type: 'blob', sha });
      }
      const t = tree.length
        ? await api('/git/trees', { base_tree: treeSha, tree })
        : { sha: treeSha };
      check(t.sha === step.expected, 'Дерево Git не совпало с локальным. Ветка не создана.');
      const result = await api('/git/commits', {
        message: step.message,
        tree: t.sha,
        parents: [parent],
        author: step.author,
        committer: step.committer,
      });
      check(result.sha && result.tree.sha === t.sha, 'GitHub вернул другой коммит');
      step.commit = result.sha;
    }
    parent = step.commit;
    treeSha = step.expected;
  }
  if (direct) {
    const current = (await ref(api, base)).object.sha;
    if (current === parent) return parent; // already pushed; idempotent replay
    check(current === head, moved);
    // PATCH идёт на /git/refs/ (множественное), в отличие от GET /git/ref/.
    await api('/git/refs/heads/' + base.split('/').map(enc).join('/'), {
      sha: parent,
      force: false,
    }, 'PATCH');
    return parent;
  }
  report('Создание ветки');
  let current;
  try {
    current = await ref(api, branch);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  if (current)
    check(current.object.sha === parent, 'Ветка синхронизации занята. Проверьте GitHub.');
  else await api('/git/refs', { ref: 'refs/heads/' + branch, sha: parent });
  plan.created = true;
  report('Открытие pull request');
  const pr = await api('/pulls', { title, body, head: branch, base });
  check(Number.isInteger(pr.number), 'Не получен номер PR');
  return pr.number;
}
