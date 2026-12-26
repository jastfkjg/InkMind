# Writing UI regression checks

Run `npm test` for storage validation, user/novel isolation, concurrent save coalescing, failed-save retry and paragraph-level preview acceptance tests. These tests use the project's existing esbuild dependency; no additional test framework is required.

## Isolated browser fixture

Use separate terminals in `frontend/`:

```bash
node tests/ui-fixture.mjs
```

```bash
VITE_API_URL=http://127.0.0.1:18991 npm run dev -- --host 127.0.0.1 --port 5198 --strictPort
```

Open `http://127.0.0.1:5198`. Sign in with `writer@example.invalid` and any nonempty test password. The fixture stores everything in memory and never connects to a real database or model. Stop both processes after testing. Never expose the fixture beyond localhost.

The fixture's `/__test/control` endpoint accepts JSON `{ "failSaves": true, "failMemos": true, "delay": 2500 }`（模型配置还支持 `emptyProviders`、`failSettings`、`failProbe`，任务重试支持 `failRetry`） to simulate failures and latency. Reset with `{ "failSaves": false, "failMemos": false, "delay": 0 }`. `/__test/state` exposes the in-memory chapters, user settings, memos, PATCH log and preview confirmations for verification. These endpoints exist only in the fixture, not the application.

## Smoke checklist

- Type in a chapter and immediately select another page: the final edit must be saved first.
- Edit during a delayed save, then leave: the newest content must win, with no overlapping PATCH requests.
- Fail saves: the editor must retain text, show retry, and prevent navigation/logout. Restore the connection and retry.
- Reopen the fixture in another tab after a failed save: offer the unsynced draft; restore only after an explicit choice.
- Select a later chapter, a mid-document selection, and a scroll position: leaving and returning must restore them.
- Generate a fixture preview: no streaming/preview content may appear in the PATCH log. Cancel restores the original; confirm uses the confirmation endpoint.
- Open version history and roll back with “save current”: the returned content must remain after autosave settles.
- Toggle focus mode and exit with Escape: global navigation and the assistant should hide and return correctly.
- Check 375px mobile width in light/dark modes, AI bottom sheets, long titles, and account-menu language/theme access.
- Check chapter search and homepage search/sort. Export and delete must remain available in More; do not delete real content while testing.

The fixture validates frontend behavior only. Real model streaming, database persistence, provider failures, native mobile keyboards and assistive technologies still need integration/device testing.

## README screenshot profile

Run `node tests/ui-fixture.mjs --demo` instead of the default fixture command to load the fictional novel “山海来信” with four chapters, readable sample prose, a character, a memo, and two illustrative model connections. Connection credentials and `.invalid` endpoints are fake; no live model is called. The other two works start without chapters and support testing the empty state. All demo data is held in memory and resets when the process restarts. Default smoke-test data and failure controls are unchanged when `--demo` is omitted. See [README capture notes](../../images/readme/README.md) for screenshot states and routes.

The same Vite command and test login above apply. Use a fresh browser profile if earlier smoke tests left local drafts or editor preferences. See [capture notes](../../images/readme/README.md) for exact screenshot states. This fixture covers selected UI flows only: it is not a complete backend, offline mode, or evidence of live model behavior.

The fixture also supports character and memo create/update/delete flows. `failSaves` covers work settings and character saves; `failMemos` covers memo creation and updates. For management-page checks, verify required fields, failed-save input retention and retry, content search, deletion cancellation, and empty states. Inspect settings, lists, and edit forms at 1440px in the browser and at the Electron minimum width of 940px, with both themes and languages.

## Desktop workspace browser scripts

The files in `tests/browser/` export Playwright CLI `run-code` functions. Run from the repository root with a logged-in fixture browser at 1440 × 900, in Chinese:

```bash
playwright-cli -s=inkmind-ui-work run-code --filename=frontend/tests/browser/library-checks.js
```

- `library-checks.js` creates an isolated work and checks first-chapter creation, search/list progress, delayed and failed saves, resume, export opening and deletion cancellation.
- `desk-checks.js` starts with demo chapter 901 open and no tools visible. It checks the reading preview, typography persistence, the pinned action, panel switching, and access to chapters and chat at 940px, 390px and 320px.
- `studio-checks.js` opens a separate tab on `/chat` using the Chinese `--demo` fixture and a mocked conversation API. It checks multi-book and chapter scope, editable proposals, long titles at desktop and phone widths, draft preservation after cancellation and a late reply, reloads and new chats. It closes its tab and can be rerun without a fixture reset.
- `studio-editor-checks.js` requires the Chinese `--demo` fixture. It mocks the conversation API in the test tab, checks failed saves, selection offsets, revision checks, confirmation, recovery from failed reads without duplicate writes, undo, chapter switching and full-page navigation with a repeated selection, then restores the manuscript.
- `studio-recovery-checks.js` opens a separate tab with the Chinese `--demo` fixture and a mocked conversation API. It verifies late edits in proposal previews, mobile change navigation, restored choices after reload, exact partial acceptance and draft preservation during interrupted chat creation. It closes its tab on exit.
- `writer-flow-checks.js` uses fresh demo data. It covers search, proofreading, inline comparison, Chinese composition events, trash recovery, background tasks and narrow screens in English dark mode.
- `review-checks.js` requires a fresh `--demo` fixture, chapter 901 open, and the Generate panel open via AI tools. It checks partial acceptance, independent title/summary choice, central comparison navigation, failed confirmation retry and cancel. Run once per fixture reset.
- `settings-preferences-checks.js` requires AI Settings open in Chinese with the default fixture provider. It checks dirty/reverted states, audit controls, model Enter commits without saving preference drafts, cross-tab retention, failed-save retry, AI language selection and save-and-leave protection.
- `setup-checks.js` requires the AI Settings connections section open. It creates a fake connection, checks protocol-compatible role assignment, retains choices after a failed save, and retries successfully.
- `reading-anchor-checks.js` requires demo data and Chinese UI. It temporarily fills chapter 901 with long prose, verifies the 718px default, side-panel reading position, font reflow and preview-cancel restoration, then restores the fixture content.
- `reference-checks.js` requires demo chapter 901, light theme, and the References panel open on People. It checks search, memo draft/retry, mutually exclusive panels, docking at 1440/1280/1180px, dark theme and focus mode.
- `record-checks.js` requires the Chinese `--demo` fixture with the original novel, character and memo. It opens and closes its own tab to verify settings navigation and reset, character search, unsaved edits, search restoration and the mobile memo drawer. It discards the test edits.
- `ui-shell-checks.js` requires the Chinese `--demo` fixture with its failed task still available and the DeepSeek connection present. It checks aligned desktop model roles, cancelling connection and task deletion, global navigation with unsaved preferences, and task retry failure/recovery. It creates and closes its own test tab, and changes only the in-memory fixture task.

Scripts write optional screenshots to `/tmp`, modify only the in-memory fixture and return a PASS result when all assertions succeed. Real model/provider execution and Electron packaging are separate integration checks. Mobile checks use Chromium viewport emulation. A physical keyboard and IME still require device testing.
