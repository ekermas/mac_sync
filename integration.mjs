import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { packets, unpack, Receiver, blobId } from './src/protocol.mjs';
import { prepare, publish } from './src/github.mjs';
const cwd = readFileSync('testdir', 'utf8');
const git = (...args) => execFileSync('git', args, { cwd });
const rev = (name) => git('rev-parse', name).toString().trim();
const wire = new Uint8Array(
  Buffer.from(readFileSync(cwd + '/send.html', 'utf8').match(/id="wire">([^<]+)/)[1], 'base64'),
);
for (const size of [512, 960, 1408]) {
  const r = new Receiver();
  let i = 0;
  for (const p of packets(wire, size)) {
    i++;
    if (i % 3 === 1) {
      r.push(p);
      r.push(p);
    }
    if (r.count && r.count === r.got) break;
    assert(i < 2000);
  }
  assert.deepEqual(r.data, wire);
}
const corrupt = wire.slice();
corrupt[41] ^= 1;
await assert.rejects(unpack(corrupt), /SHA-256/);
const m = await unpack(wire);
assert.equal(m.commits.length, 2);
assert.equal(m.commit, rev('origin/main'));
assert.equal(m.repo, 'example/demo');
assert.equal(m.commits.at(-1).id, rev('HEAD'));
assert.equal(m.commits.flatMap((c) => c.files).length, 5);
const commits = m.commits.map((c) => c.id);
let created = null,
  posted = null,
  idx = 0,
  writes = 0,
  moved = false,
  pushed = null,
  patches = 0;
export const api = async (path, payload, method = 'GET') => {
  if (payload) writes++;
  if (path === '') return { full_name: m.repo, visibility: 'private', default_branch: 'main' };
  if (method === 'PATCH' && path === '/git/refs/heads/main') {
    assert.equal(payload.force, false);
    assert.equal(payload.sha, rev('HEAD'));
    patches++;
    pushed = payload.sha;
    return { object: { sha: pushed } };
  }
  if (path === '/git/ref/heads/main')
    return { object: { sha: pushed ?? (moved ? '0'.repeat(40) : m.commit) } };
  if (path.startsWith('/git/commits/'))
    return { tree: { sha: rev(path.split('/').at(-1) + '^{tree}') } };
  if (path.startsWith('/git/trees/')) {
    const tree = git('ls-tree', '-z', path.split('/').at(-1))
      .toString()
      .split('\0')
      .filter(Boolean)
      .map((item) => {
        const [t, path] = item.split('\t'),
          [mode, type, sha] = t.split(' ');
        return { path, mode, type, sha };
      });
    return { tree };
  }
  if (path.startsWith('/git/blobs/')) {
    const data = git('cat-file', 'blob', path.split('/').at(-1));
    return { content: data.toString('base64'), encoding: 'base64', size: data.length };
  }
  if (path.startsWith('/pulls?')) return posted ? [posted] : [];
  if (path === '/git/blobs') return { sha: await blobId(Buffer.from(payload.content, 'base64')) };
  if (path === '/git/trees') {
    assert.equal(payload.base_tree, rev(commits[idx] + '~1^{tree}'));
    for (const f of payload.tree) {
      const line = git('ls-tree', commits[idx], '--', f.path).toString();
      if (!line) assert.equal(f.sha, null);
      else {
        assert.equal(f.sha, line.split(/[ \t]/)[2]);
        assert.equal(f.mode, line.slice(0, 6));
      }
    }
    return { sha: rev(commits[idx] + '^{tree}') };
  }
  if (path === '/git/commits') {
    assert.equal(payload.parents[0], idx ? commits[idx - 1] : m.commit);
    assert.equal(payload.message, m.commits[idx].message);
    return { sha: commits[idx++], tree: { sha: payload.tree } };
  }
  if (path.startsWith('/git/ref/heads/sync/')) {
    if (!created) throw Object.assign(Error('not found'), { status: 404 });
    return { object: created };
  }
  if (path === '/git/refs') {
    assert(!created);
    assert.equal(payload.sha, rev('HEAD'));
    assert.match(payload.ref, /^refs\/heads\/sync\//);
    created = payload;
    return {};
  }
  if (path === '/pulls') {
    assert(!posted);
    assert.equal(payload.base, 'main');
    assert.equal('refs/heads/' + payload.head, created.ref);
    assert(payload.title.startsWith('[Синхронизация]'));
    assert(commits.every((c) => payload.body.includes(c)));
    posted = {
      number: 14,
      state: 'open',
      base: { ref: payload.base },
      head: { ref: payload.head, sha: created.sha, repo: { full_name: m.repo } },
      body: payload.body,
    };
    return posted;
  }
  throw Error(path);
};
export function resetMock() {
  created = null;
  posted = null;
  idx = 0;
  writes = 0;
  moved = false;
  pushed = null;
  patches = 0;
}
if (process.argv[1].endsWith('integration.mjs')) {
  const directPlan = await prepare(m, api);
  assert.equal(directPlan.defaultBranch, 'main');
  assert.equal(await publish(directPlan, api, () => {}, true), rev('HEAD'));
  const totalDirect = writes;
  assert.equal(await publish(directPlan, api, () => {}, true), rev('HEAD'));
  assert.equal(writes, totalDirect);
  pushed = null;
  moved = true;
  await assert.rejects(publish(directPlan, api, () => {}, true), /Базовая ветка/);
  moved = false;
  idx = 0;
  created = null;
  posted = null;
  pushed = null;
  patches = 0;
  writes = 0;
  moved = true;
  await assert.rejects(prepare(m, api), /Базовая ветка/);
  moved = false;
  // Подменённая исходная версия файла: строгий prepare отклоняет,
  // lenient (verify=false) проходит, но сдвинутая база всё равно отклоняет.
  const tampered = structuredClone(m);
  tampered.commits[0].files[0].old = '0'.repeat(40);
  await assert.rejects(prepare(tampered, api), /Другая версия файла/);
  const lenient = await prepare(tampered, api, () => {}, false);
  assert.equal(lenient.verified, false);
  assert.equal(lenient.steps.length, m.commits.length);
  moved = true;
  await assert.rejects(prepare(tampered, api, () => {}, false), /Базовая ветка/);
  moved = false;
  const plan = await prepare(m, api);
  assert.equal(writes, 0);
  moved = true;
  await assert.rejects(publish(plan, api), /Базовая ветка/);
  assert.equal(writes, 0);
  moved = false;
  assert.equal(await publish(plan, api), 14);
  const total = writes;
  assert.equal(await publish(plan, api), 14);
  assert.equal(writes, total);
  // Существующий PR не маскируется под прямую заливку: прямой режим
  // не смотрит список PR и делает PATCH.
  assert.equal(await publish(plan, api, () => {}, true), rev('HEAD'));
  assert.equal(pushed, rev('HEAD'));
  // Повтор прямой заливки в той же вкладке: «уже залито», без PATCH.
  const patchesBefore = patches;
  assert.equal(await publish(plan, api, () => {}, true), rev('HEAD'));
  assert.equal(patches, patchesBefore);
  console.log(
    'OK: 3 QR densities, loss, duplicates, corrupted package, stale base, staged/untracked exclusion, 2 commit trees, 5 changes, 1 sync PR, replay',
  );
}
