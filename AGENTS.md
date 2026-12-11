# SixteenCloud — notes for agents

- Build: `npm run build` · Typecheck: `npm run typecheck` · Lint: `npx eslint .` · Tests: `npm test` (builds, then `node --test test/**/*.test.mjs`; tests import from `dist/`).
- Working tree uses CRLF (core.autocrlf=true); the repo stores LF.
- Page/overlay scripts are template strings: escape backslashes twice (`\s`) inside them; `test/page-scripts.test.mjs` parses each panel script.
- Pure modules (no electron imports) live in `src/shared/*` and some `src/main/*` files so tests can load them under plain node.
- Network: DoH via `app.configureHostResolver`, anti-DPI local CONNECT proxy in `src/main/anti-dpi.ts`, orchestration in `src/main/network.ts`.
- Playlist import: parsers in `src/shared/playlist-import.ts` / `playlist-sources.ts`, loaders and SoundCloud matching in `src/main/ipc/playlist-import.ts`.
- npm 11 `allow-scripts` skips electron's postinstall: after changing the electron version run `node node_modules/electron/install.js` (otherwise `node_modules/electron/dist` is missing).
- Packaged smoke: `npx electron-builder --win dir --publish never -c.directories.output=release/<dir>`, then `node scripts/smoke-packaged.mjs release/<dir>/win-unpacked/SixteenCloud.exe`. Fuses: `npx @electron/fuses read --app <exe>`.
- Live check: `node_modules/electron/dist/electron.exe . --user-data-dir=<tmp> --remote-debugging-port=9333` runs the app on a throwaway profile; drive it over CDP (`/json/list` → page websocket, `Runtime.evaluate`, `Page.captureScreenshot`).
- Periodic work in page scripts goes through `window.__scEvery(fn, ms, { background })` (defined in the overlay init script in `src/main/overlays.ts`), not `setInterval`.
- Overlay UI helpers (overlay init script in `src/main/overlays.ts`): `__scOpenSection(id)` opens any panel (geo-bypass, discord-rp, adblocker, auth-token, custom-css live under Settings with hidden rail items), `__scConfirm(button, text, onConfirm)` for destructive actions. CSS tokens: `--sc-fs-*`, `--sc-r-*`, `--sc-dur-*` in `assets/overlay.css`.
- HLS audio is never fetched by ffmpeg: `prepareAudioInput` (downloader.ts) downloads segments through the app session via `src/main/hls-local.ts` and ffmpeg reads only local files.
- Presentation (`presentation/`, Remotion): `npm run preview` (studio on :3100), `node scripts/frames.mjs <frame>... [--scale=0.5]` renders review stills to `output/frames`. Scene cuts live in `src/timeline.json`; `beatIn(sceneId)(k)` gives the scene-local frame of beat k counted from the drop (`music.drop` 6.105 s, `music.beat` 0.5277 s, phrases every 16 beats). App UI is drawn in React (`src/components/AppUI.tsx`), never screenshots. Two compositions share the cut: `SixteenCloud` (16:9) and `SixteenCloudVertical` (9:16, `npm run render:vertical`, frames with `--vertical`); scenes branch on `useVertical()` from `src/utils/layout.ts`.
- Packaged smoke must pass before a release. Chromium commits its error page under the failed URL and fires `did-finish-load` for it, so load-recovery code in `src/main/window.ts` must not treat that as success (`currentLoadFailed`).
- Panel scripts only get the i18n keys listed in their own `getScriptTranslations([...])`; a `_t('key')` missing from that list shows the raw key.
- Custom background picture (Themes panel): file in `userData/backgrounds/background`, IPC in `src/main/ipc/theme-background.ts` (dialog in main, type sniffed by magic bytes in `src/shared/theme-background.ts`), page layer `#sc-custom-bg` + `html.sc-has-bg` rules in `assets/overlay.css` that clear SoundCloud/theme fills. Dim/blur in `themes.bgDim`/`themes.bgBlur`.
- Git Bash `sed -i` rewrites CRLF files to LF; re-normalise edited files to CRLF afterwards.
