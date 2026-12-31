# Disable Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the pre-publish verification in `prepare()` toggleable via a `localStorage` flag (`qr-sync:verify-changes`), default on.

**Architecture:** `prepare(pkg, api, report, verify = true)` skips only the two per-file assertions (`f.old` match, result hash) when `verify` is false. Content reconstruction, repo/base checks, and all `publish()` checks stay unconditional. The receiver UI persists the flag and warns when verification was skipped.

**Tech Stack:** Vanilla JS modules, GitHub REST API (mock), Playwright browser test.

**Spec:** `docs/superpowers/specs/2026-12-31-disable-verification-design.md`

## Global Constraints

- Content reconstruction (fetch old blobs + `applyPatch`) must run even when verification is off — the package stores deltas, not full files.
- Repo identity and base-SHA checks in `prepare()` and all checks in `publish()` are unconditional.
- Default is verification ON; missing `localStorage` key means ON.
- Sender (`sync.py`) and package format do not change.
- When verification is off, `prepare()` returns `verified: false` in the plan.

## Review Focus

- `verify=false` with a tampered `f.old` reaches the confirm screen path (no "Другая версия файла" rejection), while `verify=true` rejects it.
- Moved base still rejects under `verify=false`.
- Flag persists across a page reload; button text follows the flag.
- `publish()` tree-hash and base re-checks are untouched.

---

### Task 1: Failing test for lenient `prepare()`

**Files:**
- Modify: `integration.mjs`

**Interfaces:**
- Produces: test that `prepare(pkg, api, report, false)` tolerates a mismatched `f.old` and returns `verified: false`, while the default rejects it and a moved base still rejects under `verify=false`.

- [ ] **Step 1: Add the test to the main block**

Before the existing PR scenario (after the direct scenario reset), insert:

```js
const tampered = structuredClone(m);
tampered.commits[0].files[0].old = '0'.repeat(40);
await assert.rejects(prepare(tampered, api), /Другая версия файла/);
const lenient = await prepare(tampered, api, () => {}, false);
assert.equal(lenient.verified, false);
assert.equal(lenient.steps.length, m.commits.length);
moved = true;
await assert.rejects(prepare(tampered, api, () => {}, false), /Базовая ветка/);
moved = false;
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test`
Expected: FAIL — `prepare` ignores the 4th argument and rejects the tampered package under `verify=false` (and/or `verified` is undefined).

- [ ] **Step 3: Commit the failing test**

```bash
git add integration.mjs docs/superpowers/specs/2026-12-31-disable-verification-design.md docs/superpowers/plans/2026-12-31-disable-verification.md
git commit -m "test: lenient prepare() should tolerate mismatched file version (failing)"
```

### Task 2: `verify` flag in `prepare()`

**Files:**
- Modify: `src/github.mjs`

**Interfaces:**
- Consumes: tampered-package test from Task 1.
- Produces: `prepare(pkg, api, report = () => {}, verify = true)`; plan includes `verified: verify`.

- [ ] **Step 1: Add the parameter and guard the two checks**

Change the signature to `export async function prepare(pkg, api, report = () => {}, verify = true)`. Guard:

```js
if (verify) check(f.old === (old?.sha ?? null), 'Другая версия файла — ' + f.path);
```

and

```js
if (verify) check(id === f.sha, 'Хеш результата не совпал — ' + f.path);
```

Add `verified: verify,` to the returned plan object.

- [ ] **Step 2: Run the suites**

Run: `npm run build && npm test`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/github.mjs site/index.html
git commit -m "Add verify flag to prepare(): skip per-file version/hash checks when off"
```

### Task 3: Toggle UI with `localStorage` persistence

**Files:**
- Modify: `src/receive.html`, `src/receive.mjs`

**Interfaces:**
- Consumes: `prepare(..., verify)` and `plan.verified` from Task 2.
- Produces: `#verify-changes` checkbox persisted under `qr-sync:verify-changes` (default checked); `#check` button text follows the flag; `review()` warns when `!plan.verified`.

- [ ] **Step 1: Add the checkbox**

In `src/receive.html`, after the `#remember` label, insert:

```html
<label><input type="checkbox" id="verify-changes" checked />Проверять изменения перед публикацией</label>
```

- [ ] **Step 2: Persist and restore the flag**

In `src/receive.mjs`, add `const VERIFY_KEY = 'qr-sync:verify-changes';` beside `TOKEN_KEY`, helpers:

```js
const readVerify = () => {
  try {
    return localStorage.getItem(VERIFY_KEY) !== '0';
  } catch {
    return true;
  }
};
const writeVerify = (on) => {
  try {
    localStorage.setItem(VERIFY_KEY, on ? '1' : '0');
  } catch {}
};
```

On startup: `$('verify-changes').checked = readVerify();` and
`$('verify-changes').onchange = () => writeVerify($('verify-changes').checked);`

- [ ] **Step 3: Wire the flag into `#check` and `review()`**

Pass `$('verify-changes').checked` as the 4th argument to `prepare()`. Set the button text on toggle and at startup:

```js
const syncVerifyBtn = () =>
  ($('check').textContent = $('verify-changes').checked ? 'Проверить изменения' : 'Собрать изменения');
```

In `review()`, when `!plan.verified`, prepend to the notice via `syncMode()`'s base text: add a leading sentence `Проверка изменений пропущена по вашему выбору. ` (implement by prefixing in `syncMode()` before the mode-specific text, or setting `$('notice')` after `syncMode()` — keep one place: prefix inside `syncMode()`).

- [ ] **Step 4: Rebuild and run suites**

Run: `npm run build && npm test && npm run test:browser`
Expected: all PASS (existing flows unchanged, default on).

- [ ] **Step 5: Commit**

```bash
git add src/receive.html src/receive.mjs site/index.html
git commit -m "Add persistent verify-changes toggle to phone page"
```

### Task 4: Browser persistence test + README

**Files:**
- Modify: `browser-test.mjs`, `README.md`

**Interfaces:**
- Consumes: `#verify-changes` from Task 3.

- [ ] **Step 1: Persistence assertion**

In `browser-test.mjs`, after the token-deletion assertions (or before the direct flow), add:

```js
await phone.uncheck('#verify-changes');
await phone.reload();
await phone.waitForLoadState('load');
assert.equal(await phone.isChecked('#verify-changes'), false);
assert.equal(await phone.textContent('#check'), 'Собрать изменения');
await phone.check('#verify-changes');
await phone.reload();
await phone.waitForLoadState('load');
assert.equal(await phone.isChecked('#verify-changes'), true);
console.log('Verify toggle persisted across reload');
```

Note: `phone` page reloads to the same `https://local.test/` route; the saved-token assertions before this block must still pass — run this block before the direct-publish scan, which re-scans anyway.

- [ ] **Step 2: Document the toggle**

In `README.md` session step 3, add one sentence: «Чекбокс „Проверять изменения перед публикацией“ сохраняется в `localStorage` этого сайта. Если он выключен, проверка версий файлов на GitHub пропускается, но сборка коммитов и сверка деревьев при публикации остаются.»

- [ ] **Step 3: Verify**

Run: `npm run build && npm test && npm run test:browser`
Expected: all PASS, including `Verify toggle persisted across reload`.

- [ ] **Step 4: Commit**

```bash
git add browser-test.mjs README.md site/index.html
git commit -m "Test verify toggle persistence and document it"
```

## Self-review

- Spec coverage: flag + persistence (Tasks 3–4), two guarded checks only (Task 2), `verified` in plan and warning (Tasks 2–3), sender untouched (no task touches it).
- Review Focus: tampered `f.old` (Task 1), moved base under `verify=false` (Task 1), persistence + button text (Task 4), `publish()` untouched (Task 2 diff scope).
- Type consistency: `prepare(pkg, api, report, verify)` used identically in Tasks 1–3; `qr-sync:verify-changes` used identically in Tasks 3–4.
