#!/usr/bin/env python3
"""Build a QR package from committed Git history. Unless --no-fetch-pull, first fetch the upstream branch and fast-forward it when safe."""
import argparse, gzip, hashlib, json, os, re, struct, subprocess, sys
import base64, tempfile, webbrowser
from pathlib import Path

def git(*args):
    return subprocess.check_output(['git', '--no-optional-locks', *args], env={**os.environ, 'GIT_NO_LAZY_FETCH': '1', 'GIT_NO_REPLACE_OBJECTS': '1'})

def delta(old, new):
    """Literal = +length,data. Copy = -length,offset. Big endian int32."""

    def num(i):
        return struct.pack('>i', i)
    if old == new:
        return num(-len(old)) + num(0) if old else b''
    if len(old) < 32:
        return num(len(new)) + new if new else b''
    index = {}
    for i in range(0, len(old) - 31, 32):
        index.setdefault(old[i:i + 32], i)
    start = i = 0
    out = bytearray()
    while i + 32 <= len(new):
        j = index.get(new[i:i + 32])
        if j is None:
            i += 1
            continue
        while i > start and j and (old[j - 1] == new[i - 1]):
            i -= 1
            j -= 1
        if i > start:
            out += num(i - start) + new[start:i]
        n = 32
        while i + n < len(new) and j + n < len(old) and (new[i + n] == old[j + n]):
            n += 1
        out += num(-n) + num(j)
        i += n
        start = i
    if start < len(new):
        out += num(len(new) - start) + new[start:]
    return bytes(out)

def collect(repo, base, branch, head, local):
    if not re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[\\w.-]{1,100}', repo, re.ASCII):
        raise ValueError('Проверьте owner/repo')
    for name in (branch, local):
        if not re.fullmatch('[\\w./-]{1,200}', name) or name.startswith('-'):
            raise ValueError('Неподдерживаемое имя ветки — ' + name)
    if len(base) != 40 or len(head) != 40:
        raise ValueError('Нужен Git SHA-1')
    if base == head:
        raise ValueError('Новых коммитов нет. Изменения рабочей копии и индекса не передаются.')
    if subprocess.call(['git', 'merge-base', '--is-ancestor', base, head]) != 0:
        raise ValueError('Ветки разошлись. Сначала синхронизируйте базу и выполните rebase.')
    ids = git('rev-list', '--max-count=101', '--reverse', base + '..' + head).decode().splitlines()
    if len(ids) > 100:
        raise ValueError('Больше 100 коммитов')
    if git('rev-list', '--merges', base + '..' + head):
        raise ValueError('Есть merge-коммиты. Требуется линейная история.')
    parts = []
    commits = []
    size = 0
    count = 0
    prev = base

    def blob(key):
        if int(git('cat-file', '-s', key)) > 10 * 1024 ** 2:
            raise ValueError('Файл больше 10 МиБ')
        return git('cat-file', 'blob', key)
    for cid in ids:
        tree, an, ae, ad, cn, ce, cd = git('show', '-s', '--no-show-signature', '--format=%T%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI', cid).decode().rstrip('\n').split('\x00')
        msg = git('cat-file', 'commit', cid).split(b'\n\n', 1)[1].decode()
        if not msg.strip():
            raise ValueError('Пустое сообщение коммита — ' + cid)
        print(cid[:9], msg.split('\n')[0][:100])
        raw = git('diff-tree', '-r', '--no-commit-id', '--raw', '--no-abbrev', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', prev, cid, '--').split(b'\x00')
        files = []
        for item, name in zip(raw[::2], raw[1::2]):
            before, after, old, new, status = item[1:].decode().split()
            path = name.decode()
            if status not in ['A', 'D', 'M'] or {before, after} - {'000000', '100644', '100755'}:
                raise ValueError('Только обычные файлы — ' + path)
            if re.search('(^|/)(\\.git|\\.env(\\..*)?|\\.npmrc|\\.netrc|id_rsa|id_ed25519|[^/]*\\.(pem|key|p12))(/|$)', path, re.I):
                raise ValueError('Возможный секрет — ' + path)
            f = dict(path=path, old=old if status != 'A' else None, size=-1)
            if status != 'D':
                data = blob(new)
                size += len(data)
                if size > 10 * 1024 ** 2:
                    raise ValueError('Сумма изменённых версий больше 10 МиБ')
                patch = delta(blob(old) if f['old'] else b'', data)
                f.update(size=len(patch), mode=after, sha=new, length=len(data))
                parts.append(patch)
            files.append(f)
            count += 1
            if count > 200:
                raise ValueError('Больше 200 операций с файлами')
            print('  ', status, path, max(f['size'], 0), 'байт')
        commits.append(dict(id=cid, tree=tree, message=msg, author=dict(name=an, email=ae, date=ad), committer=dict(name=cn, email=ce, date=cd), files=files))
        prev = cid
    if not count or git('rev-parse', base + '^{tree}').decode().strip() == commits[-1]['tree']:
        raise ValueError('Нет итоговых изменений для PR')
    meta = dict(v=2, repo=repo, base=branch, local=local, commit=base, commits=commits)
    manifest = json.dumps(meta, ensure_ascii=False, separators=(',', ':')).encode()
    raw = struct.pack('>I', len(manifest)) + manifest + b''.join(parts)
    if len(manifest) > 512 * 1024 or len(raw) > 10 * 1024 ** 2 + 512 * 1024 - 4096:
        raise ValueError('Пакет превышает лимит')
    body = b'\x01' + gzip.compress(raw, mtime=0)
    return hashlib.sha256(body).digest() + body

def is_ancestor(ancestor, descendant):
    return subprocess.call(['git', '--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant]) == 0

def in_progress():
    return any(subprocess.call(['git', '--no-optional-locks', 'rev-parse', '--verify', '-q', name]) == 0 for name in ('MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'))

def resolve(ref):
    return (git('rev-parse', '--verify', ref + '^{commit}').decode().strip(),
            git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip())

def refresh_upstream(ref, remote, branch):
    try:
        git('fetch', '--no-tags', remote, '+' + branch + ':' + ref)
    except subprocess.CalledProcessError:
        raise ValueError(f'Не удалось обновить {ref} (fetch). Проверьте сеть и доступ к remote.') from None
    base, head = resolve(ref)
    if base == head or is_ancestor(base, head):
        return base, head
    if not is_ancestor(head, base):
        raise ValueError('Ветки разошлись. Сначала синхронизируйте базу и выполните rebase.')
    if git('status', '--porcelain', '--untracked-files=no').strip() or in_progress():
        raise ValueError('Есть незафиксированные изменения. Зафиксируйте или отложите их перед pull.')
    try:
        git('pull', '--ff-only', remote, branch)
    except subprocess.CalledProcessError:
        raise ValueError('Не удалось обновить ветку (pull --ff-only). Проверьте рабочее дерево и повторите.') from None
    return resolve(ref)

def main():
    root = Path(__file__).resolve().parent
    p = argparse.ArgumentParser(description='Показать новые локальные коммиты в виде цветного QR. Сначала обновляет upstream-ветку (fetch + pull --ff-only), если не указан --no-fetch-pull.')
    p.add_argument('--base', help='Локальная ссылка на удалённую ветку, например origin/main. По умолчанию @{upstream}')
    p.add_argument('--repo', help='owner/repo. По умолчанию из адреса удалённого репозитория')
    p.add_argument('--no-fetch-pull', action='store_true', help='Не выполнять fetch/pull upstream-ветки перед сборкой пакета')
    p.add_argument('-o', '--output', help='Сохранить автономный HTML вместо временного файла и открытия браузера')
    args = p.parse_args()
    local = git('symbolic-ref', '--short', 'HEAD').decode().strip()
    if not args.base and (not git('for-each-ref', '--format=%(upstream)', 'refs/heads/' + local).strip()):
        raise ValueError('Нет отслеживаемой ветки. Укажите --base origin/main или другую базу.')
    ref = 'refs/remotes/' + args.base if args.base else git('rev-parse', '--symbolic-full-name', '@{upstream}').decode().strip()
    if not ref.startswith('refs/remotes/') or '/' not in ref[13:]:
        raise ValueError('Задайте --base origin/main')
    remote, branch = ref[13:].split('/', 1)
    if not re.fullmatch('[\\w.-]+', remote) or remote.startswith('-') or branch == 'HEAD':
        raise ValueError('Укажите --base origin/имя-ветки')
    repo = args.repo
    if not repo:
        url = git('remote', 'get-url', remote).decode().strip()
        m = re.fullmatch('(?:https://github\\.com/|git@github\\.com:|ssh://git@github\\.com/)([\\w.-]+/[\\w.-]+)', url, re.ASCII)
        if not m:
            raise ValueError('Укажите --repo owner/repo')
        repo = m[1].removesuffix('.git')
    if args.no_fetch_pull:
        base, head = resolve(ref)
    else:
        base, head = refresh_upstream(ref, remote, branch)
    data = collect(repo, base, branch, head, local)
    print(repo, branch, base[:9] + '..' + head[:9], len(data), 'байт')
    template = (root / 'sender.html').read_text(encoding='utf-8')
    html = template.replace('@@PACKET@@', base64.b64encode(data).decode('ascii'))
    if args.output:
        with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w', encoding='utf-8') as f:
            f.write(html)
        print('HTML содержит данные коммитов. Удалите его после передачи.')
    else:
        with tempfile.TemporaryDirectory(prefix='qrpr-') as tmp:
            path = Path(tmp) / 'send.html'
            path.write_text(html, encoding='utf-8')
            print(path.as_uri(), flush=True)
            webbrowser.open(path.as_uri())
            input('Когда закончите, закройте вкладку и нажмите Enter для удаления временного файла. ')
if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as e:
        sys.exit(str(e))
