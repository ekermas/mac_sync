export const MAX = 10 * 1024 * 1024,
  COUNT = 200,
  MAXWIRE = MAX + 512 * 1024;
export const utf = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { fatal: true });
export function check(v, msg = 'Некорректные данные передачи') {
  if (!v) throw Error(msg);
}
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const hash = async (data, alg = 'SHA-256') =>
  new Uint8Array(await crypto.subtle.digest(alg, data));
export function concat(...arr) {
  const b = new Uint8Array(arr.reduce((n, v) => n + v.length, 0));
  let i = 0;
  for (const v of arr) {
    b.set(v, i);
    i += v.length;
  }
  return b;
}
export function safePath(path) {
  return (
    typeof path === 'string' &&
    path.trim() === path &&
    utf.encode(path).length <= 1024 &&
    !/[\\\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(path) &&
    path
      .split('/')
      .every(
        (x) =>
          x &&
          x === x.trim() &&
          !/^(\.{1,2}|\.git|\.env(\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|.*\.(pem|p12|key))$/i.test(
            x,
          ) &&
          utf.encode(x).length <= 255,
      )
  );
}
function validate(m) {
  check(
    m &&
      m.v === 2 &&
      typeof m.repo === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(m.repo) &&
      !/\/\.{1,2}$/.test(m.repo),
    'Некорректный репозиторий',
  );
  const sha = (x) => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
  const clean = (x, n) =>
    typeof x === 'string' &&
    x.trim() &&
    x.length <= n &&
    !/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(x);
  for (const b of [m.base, m.local])
    check(
      clean(b, 200) &&
        /^[\p{L}\p{N}._\/-]+$/u.test(b) &&
        !/(^|\/)\.|\.\.|\/\/|\.lock(\/|$)|[./]$|^-/.test(b),
      'Проверьте имя ветки',
    );
  check(
    sha(m.commit) && Array.isArray(m.commits) && m.commits.length > 0 && m.commits.length <= 100,
    'Некорректная история',
  );
  let size = 0,
    total = 0,
    count = 0;
  for (const c of m.commits) {
    check(
      sha(c.id) &&
        sha(c.tree) &&
        typeof c.message === 'string' &&
        c.message.trim() &&
        !c.message.includes('\0') &&
        Array.isArray(c.files),
    );
    for (const p of [c.author, c.committer])
      check(
        clean(p.name, 250) &&
          clean(p.email, 320) &&
          clean(p.date, 40) &&
          Number.isFinite(Date.parse(p.date)),
      );
    const names = new Set();
    for (const f of c.files) {
      check(++count <= COUNT && safePath(f.path), 'Недопустимый путь или превышен лимит файлов');
      const p = f.path.normalize('NFC').toLowerCase();
      check(!names.has(p), 'Повторяющийся путь — ' + f.path);
      names.add(p);
      check(Number.isSafeInteger(f.size) && f.size >= -1);
      check(sha(f.old) || (f.old === null && f.size >= 0));
      if (f.size >= 0) {
        check(
          sha(f.sha) &&
            ['100644', '100755'].includes(f.mode) &&
            Number.isSafeInteger(f.length) &&
            f.length >= 0,
        );
        total += f.length;
        size += f.size;
      }
    }
    for (const p of names) {
      let a = p.split('/');
      while (a.pop() && a.length) check(!names.has(a.join('/')), 'Конфликт файла и папки — ' + p);
    }
  }
  check(count && total <= MAX, 'Лимит изменённых версий — 10 МиБ');
  return size;
}
async function transform(bytes, stream) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  let size = 0,
    parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAXWIRE) {
      await reader.cancel();
      throw Error('Превышен лимит распаковки');
    }
    parts.push(value);
  }
  return concat(...parts);
}
export async function unpack(wire) {
  check(wire.length > 33 && wire.length <= MAXWIRE);
  const digest = hex(wire.subarray(0, 32));
  check(hex(await hash(wire.subarray(32))) === digest, 'SHA-256 не совпал. Начните приём заново.');
  check(wire[32] < 2);
  const b = wire[32]
    ? await transform(wire.subarray(33), new DecompressionStream('gzip'))
    : wire.subarray(33);
  const end = 4 + new DataView(b.buffer, b.byteOffset, b.length).getUint32(0);
  check(end <= b.length && end <= 512 * 1024);
  const m = JSON.parse(decoder.decode(b.subarray(4, end)));
  check(validate(m) === b.length - end);
  let at = end;
  for (const c of m.commits)
    for (const f of c.files) f.data = f.size < 0 ? null : b.subarray(at, (at += f.size));
  return { ...m, digest };
}

// Independent groups of up to 32 packets, systematic Cauchy erasure code over GF(256).
const mult = new Uint8Array(65536),
  inv = new Uint8Array(256);
for (let i = 1; i < 256; i++)
  for (let j = 1; j < 256; j++) {
    let a = i,
      b = j,
      x = 0;
    while (b) {
      if (b & 1) x ^= a;
      b >>= 1;
      a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    }
    mult[i * 256 + j] = x;
    if (x === 1) inv[i] = j;
  }
function add(dst, src, c) {
  const off = c << 8;
  for (let i = 0; i < src.length; i++) dst[i] ^= mult[off + src[i]];
}
function coeff(k, row) {
  const a = new Uint8Array(k);
  if (row < k) a[row] = 1;
  else for (let i = 0; i < k; i++) a[i] = inv[i ^ row];
  return a;
}
const K = 32,
  H = 24;
export const sizes = [512, 960, 1408];
export function* packets(data, size) {
  const count = Math.ceil(data.length / size),
    groups = Math.ceil(count / K);
  for (let cycle = 0; ; cycle++) {
    for (let g = 0; g < groups; g++) {
      const k = Math.min(K, count - g * K),
        n = k + Math.ceil(k / 2);
      const src = data.subarray(g * K * size, (g * K + k) * size);
      for (let r = 0; r < n; r++) {
        const row = cycle === 0 ? r : k + (((cycle - 1) * n + r + Math.ceil(k / 2)) % (256 - k));
        const b = new Uint8Array(H + size),
          v = new DataView(b.buffer);
        b.set([81, 80, 82, 1]);
        b.set(data.subarray(0, 12), 4);
        v.setUint32(16, data.length);
        v.setUint16(20, g);
        b[22] = row;
        b[23] = sizes.indexOf(size);
        const dest = b.subarray(H);
        if (row < k) dest.set(src.subarray(row * size, (row + 1) * size));
        else {
          const c = coeff(k, row);
          for (let i = 0; i < k; i++) add(dest, src.subarray(i * size, (i + 1) * size), c[i]);
        }
        yield b;
      }
    }
  }
}
export class Receiver {
  got = 0;
  groups = new Map();
  push(b) {
    if (b.length < H || b[0] !== 81 || b[1] !== 80 || b[2] !== 82 || b[3] !== 1) return false;
    const size = sizes[b[23]],
      v = new DataView(b.buffer, b.byteOffset, b.length),
      len = v.getUint32(16),
      g = v.getUint16(20);
    if (len <= 33 || len > MAXWIRE || b.length !== H + size) return false;
    const count = Math.ceil(len / size),
      k = Math.min(K, count - g * K);
    if (k <= 0) return false;
    const id = hex(b.subarray(4, 16)) + '-' + size + '-' + len;
    if (!this.id) {
      this.id = id;
      this.count = count;
      this.data = new Uint8Array(len);
    }
    if (this.id !== id) return false;
    let rows = this.groups.get(g);
    if (rows === null) return false;
    if (!rows) this.groups.set(g, (rows = new Map()));
    const a = coeff(k, b[22]),
      payload = b.slice(H);
    for (const [i, r] of rows)
      if (a[i]) {
        const c = a[i];
        add(a, r.a, c);
        add(payload, r.payload, c);
      }
    const j = a.findIndex((x) => x);
    if (j < 0) return false;
    const scale = inv[a[j]] << 8;
    for (const arr of [a, payload])
      for (let i = 0; i < arr.length; i++) arr[i] = mult[scale + arr[i]];
    for (const r of rows.values())
      if (r.a[j]) {
        const c = r.a[j];
        add(r.a, a, c);
        add(r.payload, payload, c);
      }
    rows.set(j, { a, payload });
    this.got++;
    if (rows.size === k) {
      for (const [i, r] of rows) {
        const off = (g * K + i) * size;
        this.data.set(r.payload.subarray(0, len - off), off);
      }
      this.groups.set(g, null);
    }
    return true;
  }
}
export function applyPatch(old, patch, length) {
  const out = new Uint8Array(length),
    v = new DataView(patch.buffer, patch.byteOffset, patch.length);
  let i = 0,
    j = 0;
  function read() {
    check(i + 4 <= patch.length);
    i += 4;
    return v.getInt32(i - 4);
  }
  while (i < patch.length) {
    const code = read(),
      n = Math.abs(code);
    check(n > 0 && j + n <= length, 'Повреждена дельта');
    const at = code < 0 ? read() : i,
      src = code < 0 ? old : patch;
    check(at >= 0 && at + n <= src.length, 'Неверный диапазон дельты');
    out.set(src.subarray(at, at + n), j);
    j += n;
    if (code > 0) i += n;
  }
  check(j === length, 'Неверная длина результата');
  return out;
}
export async function blobId(data) {
  return hex(await hash(concat(utf.encode('blob ' + data.length + '\0'), data), 'SHA-1'));
}
