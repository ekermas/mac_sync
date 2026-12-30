# Fetch + ff-only pull before sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `sync.py` fetches the upstream branch matching the active local branch and fast-forwards it when safe, before building the QR package; the PR addressee stays that upstream branch.

**Architecture:** In `main()`, after resolving `local`/`remote`/`branch`/`repo`, call a new `refresh_upstream(ref, remote, branch)` that fetches only the named branch, then decides (ancestor checks + cleanliness) whether a `pull --ff-only` is safe. `collect()` is unchanged and runs on the re-resolved SHAs. `--no-fetch-pull` skips the whole step.

**Tech Stack:** Python 3.10+ stdlib only, Git CLI, `unittest`.

**Spec:** `docs/superpowers/specs/2026-12-30-fetch-pull-before-sync-design.md`

## Global Constraints

- No push, no merge, no rebase; never create a merge commit or rewrite local SHAs.
- Fetch only the named branch: `git fetch --no-tags <remote> <branch>:refs/remotes/<remote>/<branch>`.
- Pull only as `git pull --ff-only <remote> <branch>`, and only when `HEAD` is an ancestor of the fetched tip and the tracked tree is clean.
- Error messages in Russian, in the style of existing `sync.py` messages.
- `--no-fetch-pull` is opt-out; default behavior fetches/pulls. `-o` mode also fetches/pulls.
- PR addressee remains the upstream branch name (`pkg.base`), never the local branch name.

## Review Focus

- Remote branch deleted / fetch fails → abort before packaging, `HEAD` unchanged.
- Untracked file would be overwritten by the fast-forward → `pull --ff-only` refuses, `HEAD` unchanged.
- Merge/rebase already in progress → abort before pull, not after a failed pull.
- `--base` pointing at a different remote/branch than the local upstream → fetch/pull and PR addressee follow `--base`, not the local upstream.
- Local branch without upstream and no `--base` → existing error before any fetch attempt.

---

### Task 1: Tests for fetch/ff-pull, divergence and dirty-tree guards

**Files:**
- Create: `fetch-pull-test.py`

**Interfaces:**
- Produces: a `unittest` suite runnable as `python3 fetch-pull-test.py` (exit 0 on pass), building a bare remote and two clones in a temp dir; runs `sync.py` via `sys.executable` with `--repo example/demo --base origin/main` (remote URL is a local path, so `--repo` is required).

- [ ] **Step 1: Write the failing test suite**

Use helpers: `g(cwd, *args)` (git with `-c user.name=Test -c user.email=test@example.org`), `run_sync(work, *extra)` returning the `subprocess.CompletedProcess` for `sync.py -o <out>`. Set up once per test: bare remote `git init --bare -b main`, clone `work1` (seed file, push `-u origin main`), clone `work2` (advances the remote). Tests:

1. `test_local_ahead_builds_package` — work1 adds a commit; sync exits 0, `-o` file exists, `HEAD` unchanged.
2. `test_remote_ahead_fast_forwards` — work2 adds a commit and pushes; sync exits non-zero with `Новых коммитов нет` (range empty after pull), `HEAD` equals the new remote tip, no `-o` file.
3. `test_diverged_aborts_before_pull` — both clones add commits; sync exits non-zero with `разошлись` (case-insensitive), `HEAD` unchanged, worktree clean, no `-o` file.
4. `test_dirty_tracked_aborts_before_pull` — work2 advances remote; work1 dirties a tracked file; sync exits non-zero, `HEAD` unchanged, dirty content preserved.
5. `test_no_fetch_pull_uses_stale_base` — both clones add commits, run with `--no-fetch-pull`; sync exits 0 (stale local base used), `HEAD` unchanged, `origin/main` ref unchanged.

- [ ] **Step 2: Run the suite to verify it fails**

Run: `python3 fetch-pull-test.py`
Expected: FAIL — tests 2, 3, 4 (and possibly 5) fail because `sync.py` has no fetch/pull or `--no-fetch-pull` flag yet.

- [ ] **Step 3: Commit the failing tests**

```bash
git add fetch-pull-test.py docs/superpowers/specs/2026-12-30-fetch-pull-before-sync-design.md docs/superpowers/plans/2026-12-30-fetch-pull-before-sync.md
git commit -m "test: add fetch/ff-pull scenarios for sync.py (failing)"
```

### Task 2: Implement fetch + ff-only pull with pre-pull guards

**Files:**
- Modify: `sync.py`
- Modify: `fixture.py:33` (pass `--no-fetch-pull` to the `sync.py` call — its remote is the fake `git@github.com:example/demo.git`)

**Interfaces:**
- Consumes: existing `git()` (raises `CalledProcessError` on failure) and `main()`'s resolved `ref`, `remote`, `branch`.
- Produces: `is_ancestor(ancestor, descendant) -> bool` via `subprocess.call(['git', '--no-optional-locks', 'merge-base', '--is-ancestor', ancestor, descendant])`; `refresh_upstream(ref, remote, branch) -> tuple[str, str]` returning re-resolved `(base, head)` SHAs; flag `--no-fetch-pull` (`action='store_true'`).

- [ ] **Step 1: Add `is_ancestor` and `refresh_upstream`**

`refresh_upstream` must, in order: fetch the single refspec; re-resolve `base`/`head`; return immediately if `base == head` or `is_ancestor(base, head)`; if `is_ancestor(head, base)`, require clean tracked tree (`git status --porcelain --untracked-files=no` empty) and no in-progress merge/rebase (`git rev-parse --verify -q MERGE_HEAD` / `REBASE_HEAD` fail), then `git pull --ff-only <remote> <branch>` and re-resolve both SHAs; otherwise raise `ValueError('Ветки разошлись. Сначала синхронизируйте базу и выполните rebase.')` (same wording as `collect()`).

- [ ] **Step 2: Wire into `main()`**

Add `--no-fetch-pull` to the argument parser. Replace the direct `base`/`head` resolution with: if `args.no_fetch_pull`, resolve as before; else `base, head = refresh_upstream(ref, remote, branch)`. No other call-site changes; `collect()` runs unchanged.

- [ ] **Step 3: Run the new suite**

Run: `python3 fetch-pull-test.py`
Expected: PASS (5 tests).

- [ ] **Step 4: Run the existing suites**

Run: `npm test`
Expected: PASS (`OK: 3 QR densities, ... 1 sync PR, replay`).

Run: `npm run test:browser`
Expected: PASS (`Test PR passed with confirmation and mock API`).

- [ ] **Step 5: Commit**

```bash
git add sync.py fixture.py fetch-pull-test.py
git commit -m "Fetch upstream and ff-only pull before building QR package"
```

### Task 3: Document the new behavior

**Files:**
- Modify: `README.md` (sections «Один раз перед работе», «Каждый сеанс», «Проверки и ограничения»)

- [ ] **Step 1: Update README**

Remove the claim that the command does no fetch/pull. State: before packaging, `sync.py` fetches the upstream branch (or `--base`) and fast-forwards it only when safe; on divergence or a dirty tracked tree it stops before pulling; `--no-fetch-pull` disables this; the PR addressee is the upstream branch. Note that `fetch`/`pull` happen in `sync.py`, including for `-o`, not in the browser page.

- [ ] **Step 2: Verify no stale claims remain**

Run: `grep -n 'не делает fetch\|не делает fetch, push' README.md || true`
Expected: no matches.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "Document fetch/ff-only pull before QR packaging"
```

## Self-review

- Spec coverage: fetch-only-named-branch (Task 2), ff-only + pre-checks (Tasks 1–2), addressee unchanged (Task 2, tests use `--base`), `--no-fetch-pull` (Tasks 1–2), `-o` included (flag is checked before either output branch), README (Task 3). No gaps.
- Review Focus: fetch failure is a `CalledProcessError` from `git()` (Task 2, existing `__main__` handler); untracked overwrite is refused by `pull --ff-only` itself; in-progress merge/rebase checked explicitly (Task 2); `--base` divergence from upstream is exercised by all tests using `--base`; no-upstream error path is untouched existing code.
