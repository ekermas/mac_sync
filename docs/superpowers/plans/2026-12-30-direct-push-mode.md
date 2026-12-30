# Direct Push Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the phone page publish either as a pull request (default) or directly into the base branch, fast-forward only.

**Architecture:** `prepare()` and the commit-building loop in `publish()` stay shared. `publish(plan, api, report, direct)` forks only at the finale: PR mode creates `sync/qr-…` + `/pulls`; direct mode re-checks the base ref and `PATCH`es `/git/ref/heads/<base>` with `{ sha, force: false }`. The receiver UI picks the mode with a radio group in `#confirm`.

**Tech Stack:** Vanilla JS modules, GitHub REST API, Playwright browser test, `node:test`-style asserts in `integration.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-30-direct-push-mode-design.md`

## Global Constraints

- Never force-push, merge, or rebase; direct update is fast-forward only (`force: false`).
- Direct mode is allowed on any branch, including the default branch; UI warning is the guard.
- No automatic fallback from direct to PR on GitHub rejection (403/422/protected branch).
- Sender (`sync.py`, `sender.html`) and the QR package format do not change.
- Replay after a successful direct push returns the final SHA without any write.
- Default mode is PR; mode choice lives only in the receiver `#confirm` block.

## Review Focus

- Base moves between `prepare()` and `publish()` in direct mode → abort before any write (existing ref check, pinned in Task 1).
- PATCH rejected by branch protection (422/403) → error shown, no PR created, no fallback.
- Re-running `publish` after a successful direct push → returns final SHA, zero additional writes.
- Direct mode on a non-`main` base branch → PATCH targets that branch, not `main`.
- UI radio switched after consent given → publish button/consent text follow the selected mode before click.

---

### Task 1: Failing tests for direct publish in the mock API

**Files:**
- Modify: `integration.mjs`

**Interfaces:**
- Produces: mock `api(path, payload, method = 'GET')` distinguishing PATCH from GET; state variable `pushed` (final SHA after a direct push); main-block direct scenario before the existing PR scenario.

- [ ] **Step 1: Extend the mock**

Change `export const api = async (path, payload) => {` to `async (path, payload, method = 'GET')`. Add `let pushed = null` beside `created`/`posted`. In the `/git/ref/heads/main` branch return `pushed ?? (moved ? '0'.repeat(40) : m.commit)`. Add a PATCH handler before the `/git/refs` handler:

```js
if (method === 'PATCH' && path === '/git/ref/heads/main') {
  assert.equal(payload.force, false);
  assert.equal(payload.sha, rev('HEAD'));
  pushed = payload.sha;
  return { object: { sha: pushed } };
}
```

- [ ] **Step 2: Add the direct scenario to the main block**

Before the existing `moved = true; await assert.rejects(prepare(...))` sequence, insert:

```js
const directPlan = await prepare(m, api);
assert.equal(directPlan.defaultBranch, 'main');
assert.equal(await publish(directPlan, api, () => {}, true), rev('HEAD'));
const totalDirect = writes;
assert.equal(await publish(directPlan, api, () => {}, true), rev('HEAD'));
assert.equal(writes, totalDirect);
```

Then reset mock state for the PR scenario: `idx = 0; created = null; posted = null; pushed = null; writes = 0;` before the existing `moved = true` prepare test. (The existing PR assertions are unchanged.)

- [ ] **Step 3: Run to verify it fails**

Run: `npm test`
Expected: FAIL — `defaultBranch` undefined and/or `publish` ignores the 4th argument and tries the PR path against the reset/changed mock.

- [ ] **Step 4: Commit the failing tests**

```bash
git add integration.mjs docs/superpowers/specs/2026-12-30-direct-push-mode-design.md docs/superpowers/plans/2026-12-30-direct-push-mode.md
git commit -m "test: add direct-publish scenario to mock API (failing)"
```

### Task 2: Implement direct publish in `src/github.mjs`

**Files:**
- Modify: `src/github.mjs`

**Interfaces:**
- Consumes: mock `api(path, payload, method)` from Task 1.
- Produces: `client` accepting a method argument; `prepare()` returns `defaultBranch`; `publish(plan, api, report = () => {}, direct = false)` returns PR number in PR mode and final commit SHA in direct mode.

- [ ] **Step 1: Add PATCH support to `client`**

Change the returned function to `(route, body, method = body ? 'POST' : 'GET')` and use `method: method` in the `fetch` call.

- [ ] **Step 2: Return `defaultBranch` from `prepare()`**

Add `defaultBranch: repo.default_branch || base,` to the returned plan object.

- [ ] **Step 3: Fork the finale of `publish()`**

After the commit-building loop and the existing `check((await ref(api, base)).object.sha === head, moved)`, branch:

```js
if (direct) {
  const current = (await ref(api, base)).object.sha;
  if (current === parent) return parent; // already pushed; idempotent replay
  check(current === head, moved);
  await api('/git/ref/heads/' + base.split('/').map(enc).join('/'), { sha: parent, force: false }, 'PATCH');
  return parent;
}
```

Then the existing sync-branch + PR code follows unchanged. Keep `plan.created = true` only in the PR branch (direct retry after a failed PATCH relies on cached `step.commit`, not on `plan.created`).

- [ ] **Step 4: Run the suites**

Run: `npm test`
Expected: PASS (`OK: … 1 sync PR, replay`).

- [ ] **Step 5: Commit**

```bash
git add src/github.mjs
git commit -m "Add direct fast-forward publish to base branch"
```

### Task 3: Mode choice on the phone page

**Files:**
- Modify: `src/receive.html`, `src/receive.mjs`

**Interfaces:**
- Consumes: `prepare()` plan with `defaultBranch`; `publish(plan, api, report, direct)`.
- Produces: radio `#mode-pr` / `#mode-direct` (`name="mode"`, PR checked); publish button text, `#notice`, `#consent-text`, `#publish-hint` and `#done` link all follow the selected mode.

- [ ] **Step 1: Add the radio group and ids**

In `#confirm`, before `#consent`, insert:

```html
<label><input type="radio" name="mode" id="mode-pr" value="pr" checked />Через pull request</label>
<label><input type="radio" name="mode" id="mode-direct" value="direct" />Напрямую в <span id="mode-base"></span></label>
```

Wrap the consent text in `<span id="consent-text">…</span>` and give the small hint under `#publish` `id="publish-hint"`.

- [ ] **Step 2: Wire `syncMode()`**

In `receive.mjs`, add `const direct = () => $('mode-direct').checked;` and a `syncMode()` that sets: publish button text (`Создать pull request` / `Залить напрямую в ${plan.base}`), `#notice` (PR: existing text; direct: warning naming the branch, «без ревью… коммиты сразу в ветку», extra sentence when `plan.base === plan.defaultBranch`), `#consent-text` (PR: existing text; direct: «…разрешаю их прямую заливку в ${plan.base} без PR.»), `#publish-hint` («Будет создана отдельная ветка…» / «Ветка будет обновлена напрямую. Откатить можно только отдельным коммитом.»). Call it from `review()` (after setting `#mode-base`) and on `change` of both radios; unchecking consent still disables publish as before.

- [ ] **Step 3: Publish handler**

Pass `direct()` as the 4th argument to `publish`. On success: PR mode keeps the existing result/link; direct mode sets `$('result').textContent = plan.repo + ' · залито напрямую в ' + plan.base` and `$('link').hidden = true` (show it again if a later PR publish happens — set `hidden = false` in the PR branch).

- [ ] **Step 4: Rebuild and run existing suites**

Run: `npm run build && npm test && npm run test:browser`
Expected: all PASS (PR flow unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/receive.html src/receive.mjs site/index.html
git commit -m "Add PR/direct mode choice to phone confirmation"
```

### Task 4: Browser test for direct flow + README

**Files:**
- Modify: `browser-test.mjs`, `README.md`

**Interfaces:**
- Consumes: radio ids and direct result text from Task 3; mock `api(path, payload, method)` from Task 1.

- [ ] **Step 1: Pass the HTTP method through the browser route**

In the `api.github.com` route handler, call `await api(path, payload, req.method())`.

- [ ] **Step 2: Second scan with direct publish**

After the token-deletion assertions, re-scan using the same frame loop as the first flow (goto `https://local.test/`, fill `MOCK-TOKEN`, click `#check`, wait for `#confirm`), then:

```js
await phone.check('#mode-direct');
assert.equal(await phone.textContent('#publish'), 'Залить напрямую в main');
await phone.check('#consent');
await phone.click('#publish');
await phone.locator('#done').waitFor({ timeout: 5000 });
assert.equal(await phone.locator('#link').isHidden(), true);
assert(await phone.locator('#result').textContent().then((t) => t.includes('напрямую в main')));
console.log('Direct push passed with mock API');
```

Note: the mock's `/pulls?` state from the first flow does not affect direct publish (no `/pulls` calls).

- [ ] **Step 3: Update README**

Remove/replace unconditional claims: line 3 «Слияние остаётся за вами» → mention both modes; step 5 of the session flow → direct alternative; «Проверки и ограничения» bullet about the destination branch → direct mode is FF-only, protection rules apply. State the token needs Contents only for direct mode, Pull requests only for PR mode.

- [ ] **Step 4: Verify**

Run: `npm run build && npm test && npm run test:browser`
Expected: all PASS, including `Direct push passed with mock API`.

- [ ] **Step 5: Commit**

```bash
git add browser-test.mjs README.md site/index.html
git commit -m "Test direct push flow in browser and document mode choice"
```

## Self-review

- Spec coverage: receiver-only choice (Tasks 3–4), shared prepare/commit build (Task 2), FF-only PATCH with `force: false` (Tasks 1–2), idempotent replay (Tasks 1–2), no fallback (Task 2, error propagation), default-branch warning via `defaultBranch` (Tasks 2–3), token scopes (Task 4), sender untouched (no task touches it).
- Review Focus: base moved mid-publish (existing `moved` check, Task 1 scenario), protection rejection (PATCH error propagates, Task 2), replay (Task 1 asserts zero extra writes), non-`main` base (PATCH path built from `base`, Task 2), radio/consent sync (Task 3 `syncMode`).
- Type consistency: `publish(plan, api, report, direct)` used identically in Task 1 tests, Task 2 implementation, Task 3 handler; `api(path, payload, method)` used identically in Tasks 1 and 4.
