<div align="center">

<img src="icons/sixteencloud_logo_light.svg" width="96" alt="SixteenCloud logo">

# SixteenCloud

**A desktop SoundCloud client that feels native.**
Ad-free playback · synced lyrics · 10-band EQ · visualizer · AI track filter · downloads · Discord RPC

[![Latest release](https://img.shields.io/github/v/release/npukolno/sixteencloud?style=flat-square&label=latest&color=e8500a)](https://github.com/npukolno/sixteencloud/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/npukolno/sixteencloud/total?style=flat-square&label=total%20downloads&color=333)](https://github.com/npukolno/sixteencloud/releases)
[![Platforms](https://img.shields.io/badge/platform-Linux%20%7C%20Windows%20%7C%20macOS-333?style=flat-square)](#install)
[![License](https://img.shields.io/badge/license-MIT-333?style=flat-square)](LICENSE)

[Website](https://sixteencloud.com) · [Install](#install) · [Features](#features) · [Screenshots](#screenshots) · [Build from source](#build-from-source)

</div>

---

SixteenCloud wraps the SoundCloud web player in Electron and adds the parts a music app should have: a real tray, media keys and MPRIS on Linux, a proper mini player, offline downloads, synced lyrics, an equalizer, themes and in-app updates. It targets Linux first, with Windows and macOS builds from the same codebase.

> Unofficial client. Not affiliated with, endorsed by, or sponsored by SoundCloud.

![SixteenCloud v3.1.3 Patch Update](docs/assets/sixteencloud-v3.1.3.jpg)

## Screenshots

![Discover](docs/screenshots/home.jpg)

### Settings and appearance

| Settings | Themes |
| :---: | :---: |
| ![Settings](docs/screenshots/settings.jpg)<br>*Language, accent color, keybinds, visualizer* | ![Themes](docs/screenshots/themes.jpg)<br>*Default, AMOLED Black, Light, Nord, Catppuccin Mocha, Dracula* |

### Playback tools

| Synced lyrics | Downloader |
| :---: | :---: |
| ![Synced lyrics](docs/screenshots/lyrics.jpg)<br>*Full-screen synced lyrics over a blurred cover backdrop* | ![Downloader](docs/screenshots/downloader.jpg)<br>*Queue, quality presets, output folder, history* |

### Lyrics sync

![Lyrics sync](docs/screenshots/sync.jpg)
*Make time-synced lyrics for any track: models on your computer place every line in time*

### Player tools

![Player tools](docs/screenshots/player.jpg)
*Skip promoted tracks and previews, playback speed, sleep timer, notifications, ListenBrainz*

### Integrations and protection

| Adblocker | Discord Rich Presence |
| :---: | :---: |
| ![Adblocker](docs/screenshots/adblocker.jpg)<br>*Request blocking, custom rules, whitelist* | ![Discord Rich Presence](docs/screenshots/discord.jpg)<br>*Track, artist, elapsed time and buttons* |

## Features

- **Ad-free playback** — request filtering plus cosmetic cleanup of promoted content.
- **Widevine DRM playback** — protected SoundCloud tracks (`ctr-encrypted-hls`) play normally instead of auto-skipping (powered by castLabs ECS with automatic Widevine CDM updates and VMP signing on Windows and macOS).
- **Synced lyrics** — LRC from LRCLIB, NetEase and QQ; plain lyrics from Genius, Musixmatch, lyrics.ovh, AZLyrics, ChartLyrics and lyrist. Smarter track matching, a sync-offset slider, an "other versions" picker and a blurred full-screen mode with ±0.5 s sync nudges, a version switcher and the cover next to the title.
- **Lyrics sync** — make your own time-synced lyrics from the Sync tab. Local speech models align the lines and words to the audio. Preview a line, adjust its start time, save the result to the lyric library, or export an LRC file. Russian and English models download on demand. The results include elapsed times by stage and sampled memory use.
- **Player tools** — skip promoted tracks and 30-second previews, resume where you left off after a restart, playback speed, sleep timer, seek steps of 5–30 s, an A–B loop (`Alt+J` / `Alt+L` / `Alt+K`, rebindable), track-change notifications and ListenBrainz scrobbling.
- **AI track detector** — optional local audio analysis (no external APIs) that marks AI-generated tracks (Suno / Udio) with an `AI` badge in the player bar, on track pages and in feeds, with quick skip/allow controls and optional auto-skip.
- **Player bar shortcuts** — Lyrics, Download and Save offline buttons right next to the cover in SoundCloud's own player bar.
- **Accent from cover art** — the whole interface can take its colour from the playing track.
- **Search shortcuts** — `/` or Ctrl+K focuses search; recent queries open as a dropdown.
- **10-band equalizer** — presets and custom curves, plus a preamp and a limiter / loudness leveller. It runs on a master bus that every track flows through, so it stays applied across track changes.
- **Audio visualizer** — side bars, centre bars, progress wave, kick-reactive cover glow, oscilloscope, window edge glow, retro LED meter and a spectrogram behind the player. All driven by the real analyser node and coloured from the cover art.
- **Downloads** — single tracks, playlists (three tracks at a time, packed into a zip), all your likes and the current play queue. The download queue survives restarts and supports cancellation and retry. Downloads are streamed to disk and duplicate filenames get a numbered suffix.
- **Offline library** — open saved tracks from the offline panel or the tray and play them without a network connection. HLS saves are converted to local audio. The offline player supports seeking and advances through the library.
- **Mini player** — always-on-top window that follows your theme and accent, with like and lyrics buttons.
- **Feed without reposts** — show, fold or hide reposts in the home feed.
- **Discord Rich Presence** — current track, artist, artwork, progress and optional "Listening to &lt;Artist&gt;" header (`status_display_type` + live settings sync). Works with Discord, Discord Phoenix and Vesktop.
- **Linux integration** — tray, MPRIS (`org.mpris.MediaPlayer2.sixteencloud`), media keys, desktop entry, notification controls.
- **Windows taskbar** — previous / play-pause / next under the window thumbnail and track progress on the taskbar button.
- **Battery saver** — on battery power the visualizer, blur and animations switch off (can be disabled in Settings).
- **Side panel that stays out of the way** — grouped icons with live status dots (EQ, geo proxy, downloads); the page makes room for it on mid-size windows, tucks it behind an edge handle on narrow ones; `Ctrl+G` hides it.
- **Titlebar** — back, forward and reload, plus live chips for the sleep timer, the geo proxy and download progress.
- **Toasts and ambient glow** — short in-app confirmations and a soft glow from the cover colours above the player bar.
- **Bookmarks sidebar** — saved tracks, sets and profiles with covers, pins, folders, drag to reorder and timecode bookmarks for long mixes.
- **Themes & accents** — accent color, dark/light, custom CSS.
- **Playlist import** — paste a playlist or album link from Spotify (full playlists, not just the first 100), Apple Music, YouTube / YouTube Music, Deezer, Yandex Music, Bandcamp, Zvuk or VK (VK and other sign-in pages open in a window and are read from there), or a plain track list. Files: CSV (Exportify, TuneMyMusic, Soundiiz), TXT, M3U/M3U8, PLS, XSPF, iTunes/Apple Music XML and the Spotify data export JSON. Every track is searched on SoundCloud and ranked by title, artist and length, with remixes, DJ mixes, re-uploads and 30-second previews pushed down unless the source asks for them. Review the matches, pick another version or skip, then create a private or public SoundCloud playlist (split into parts above 500 tracks) or save the tracks to a bookmark folder.
- **Anti-block without a VPN** — an optional local proxy gets SoundCloud past provider filters. The default method substitutes the server name: SoundCloud's CloudFront serves every host behind the certificate of another one, so a blocked name (soundcloud.com, i1.sndcdn.com) is reached with an unblocked SoundCloud name in the TLS handshake while the real host stays in the encrypted Host header. The local end of that tunnel uses a certificate generated in memory and trusted only inside the app, only for those hosts. TLS record and TCP splitting of the ClientHello are available as alternatives. The connection check compares direct access with the anti-block route and downloads a real audio segment, so it also tells apart providers that throttle SoundCloud audio (which only a proxy or VPN fixes). The offline screen offers to turn the anti-block on when SoundCloud does not load.
- **Proxies with a login** — SOCKS5 and HTTP proxies with a username and password work through a local bridge (Chromium cannot authenticate to SOCKS5 itself).
- **Secure DNS** — DNS over HTTPS in automatic or strict mode with Cloudflare, Google, Quad9, AdGuard or a custom server; the other providers act as fallbacks.
- **Geo-unblock** — optional proxy routing for region-locked catalogs.
- **History** — locally stored listening history with search.
- **Settings backup** — export or import the whole profile (themes, custom CSS, EQ presets, bookmarks, keybinds, adblock rules) as one JSON file. Tokens are never included.
- **Tokens in the OS keychain** — the SoundCloud and ListenBrainz tokens are encrypted with the system keyring when one is available.
- **Auto-update** — Windows and AppImage builds check GitHub Releases (Windows builds are unsigned, so SmartScreen warns before the first run).

## Install

Grab the latest asset from [Releases](https://github.com/npukolno/sixteencloud/releases/latest).

Maintainers can find the [distribution and signing guide](packaging/README.md) in the repository.

### Windows

Download **`SixteenCloud.Setup.VERSION.exe`** and run it. The installer is per-user and does not require administrator rights. If SmartScreen warns about an unsigned publisher, choose **More info → Run anyway**.

### Linux

| Format | Install |
| --- | --- |
| **AppImage** | `chmod +x SixteenCloud*.AppImage && ./SixteenCloud*.AppImage` |
| **Debian / Ubuntu** | `sudo dpkg -i SixteenCloud*.deb` then `sudo apt -f install` if needed |
| **Arch / pacman** | `sudo pacman -U SixteenCloud*.pacman` |

On Wayland, if the window does not appear, launch with `--ozone-platform=wayland` or run under XWayland.

### macOS

Download **`SixteenCloud.Setup.VERSION.zip`**, unzip and drag `SixteenCloud.app` to Applications. The build is unsigned and x86_64 only; clear the quarantine flag once:

```bash
xattr -dr com.apple.quarantine /Applications/SixteenCloud.app
```

## Auto-update

| Build | Update path |
| --- | --- |
| Windows (NSIS) | In-app banner → download → restart. Installs silently. |
| Linux AppImage | In-app banner → download → restart. |
| Linux deb / RPM | Update via your package manager or install a newer package manually. |
| Linux pacman | Not auto-installed by the app — update the package manually. |
| macOS zip | Manual replacement (unsigned builds cannot self-install). |

Updates are read from GitHub Releases of this repository.

## Build from source

Requirements: Node.js 22.12+ and npm. Linux packaging additionally needs standard Electron build tooling (`fakeroot`, `dpkg`, `rpm` optional); macOS `.dmg` creation must run on macOS.

```bash
git clone https://github.com/npukolno/sixteencloud.git
cd sixteencloud
npm ci
npm run typecheck
npm run lint
npm test
npm start
```

Packaging:

```bash
npm run package:linux   # AppImage + deb + pacman → release/
bash packaging/build-rpm.sh  # Linux x64, after package:linux, requires rpmbuild
npm run package          # Windows NSIS → release/ (run on Windows or Wine-capable CI)
npm run package:mac      # macOS zip → release/ (unsigned; run on macOS for signing/notarization)
```

The Windows installer workflow installs the build on a clean runner and checks FFmpeg, profile migration, offline playback and session reset. A manual run can install the published 3.0.4 release first and test an in-place upgrade. Set the GitHub secrets `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD` to sign manual builds. The workflow uploads the installer and update metadata as artifacts.

### Measuring Lyrics Sync

The reference fixtures live in `test/fixtures/lyricsync`. For the English fixture, download Bautsch’s 43-second CC0 recording and sync the first four lines using the 0–21 second segment. The reference timestamps come from the English captions for that recording. [Recording](https://commons.wikimedia.org/wiki/File:AuldLangSyne.ogg) · [Caption reference](https://commons.wikimedia.org/wiki/TimedText:AuldLangSyne.ogg.en.srt)

```bash
node scripts/evaluate-lyricsync.mjs test/fixtures/lyricsync/auld-lang-syne.lrc exported.lrc
```

The report shows line coverage, the share of reference lines within 500 ms, and median and 90th-percentile onset error. Caption timing and the short sample limit what these numbers say about other songs.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/main/` | Electron main process, one module per concern: window, adblocker, geo-bypass, input, mini-player, overlays, updater, Linux integration |
| `src/main/ipc/` | IPC handlers: store and secrets, downloader, lyrics, auth, scrobbling, settings backup; pure validators and parsers are unit-tested |
| `src/preload/` | Sandboxed preload bridges (`preload.ts`, `mini-preload.ts`) |
| `src/renderer/overlays/` | Injected overlay UI (titlebar, sidebar, lyrics, EQ, settings, visualizer) |
| `src/renderer/mini-player/`, `src/renderer/page/` | Mini-player window and page scripts written as TypeScript and bundled with esbuild |
| `src/shared/` | Types, constants, i18n, user-agent |
| `native/pulse-sixteencloud.c` | `LD_PRELOAD` shim that brands the PulseAudio stream |
| `assets/` | Icons, overlay CSS, fonts, installer artwork |
| `docs/screenshots/` | README screenshots |
| `scripts/` | Preload, renderer and pulse-shim bundling, icon generation |
| `test/` | `node --test` suites (validators, parsers, i18n parity, audio bus, page script syntax) |

## License

[MIT](LICENSE) © ocb2016 publishing®
