# VoiceShop

Desktop video-dubbing and voiceover studio for Windows. Import a silent video (or strip audio off a spoken one),
record voiceovers in sync with the picture, shape the voice with a real-time FX chain, follow an `.srt`/`.vtt` script
in a teleprompter overlay, invite teammates into a live party session, and render a finished MP4 with FFmpeg.

Built with **Electron 33 + React 18 + TypeScript + Vite**. Audio runs on the Web Audio API with a custom
`AudioWorklet` DSP chain shared by live monitoring, timeline playback and offline export. Video/audio I/O and
encoding are handled by the bundled **FFmpeg** (`ffmpeg-static`) and **FFprobe** (`ffprobe-static`).

---

## 1. What ships in the box

| Area | What you get |
|---|---|
| **NLE workspace** | Dark multi-panel layout: Media Pool, live Preview monitor with transport, Inspector / Voice lab / Record tabs, multi-track timeline. |
| **Timeline** | Video tracks, original-audio tracks, unlimited voiceover/SFX tracks, subtitle track. Waveform previews, video thumbnail strips, cut/trim handles, **razor tool**, split-at-playhead, drag-move, snapping to clip edges / playhead / cue edges, zoom (10–400 px/s), mute/lock/arm per track, per-track volume, per-clip gain, **volume keyframes** (double-click to add, drag vertically, double-click dot to delete). |
| **Import** | `.mp4 .mov .mkv .webm .m4v .avi .wav .mp3 .m4a .aac .flac .ogg .opus .png .jpg .webp` via the native file dialog. Video imports are copied into the app media store, probed with FFprobe, audio is extracted to a 48 kHz stereo WAV for the audio engine, a thumbnail is generated, and a waveform envelope is computed. Video assets land on the video track **and** their original audio lands on the original-audio track. |
| **Subtitles** | Import `.srt` and `.vtt` onto a dedicated subtitle track (cue chips on the clip), with a **teleprompter overlay** on the preview showing the active cue large and the next cue with a countdown. Toggle from toolbar or preview bar. |
| **Recording** | Pick any microphone, pick the armed voiceover track, optional **3-2-1 countdown**, record while the timeline plays in the background. Raw take is written as a WAV the moment you stop, placed at the playhead you recorded from, with the selected FX preset attached. |
| **Voice changer / FX** | Live worklet chain: pitch shift (−12…+12 st), formant shift, 3-band EQ, noise gate / denoiser, ring-mod "robot", band-limited "radio" with saturation, makeup gain, full bypass. 10 presets (Deep, High, Radio, Robot, Narrator, Chipmunk, Monster, Whisper, Interview, Clean). Same DSP previews live on the mic (Voice lab), on clip playback (audition), and inside the exported mix. All FX are **non-destructive** — stored on the clip, never baked into the take. |
| **Party mode** | **Host Party** generates a 6-character share code and opens a WebSocket server + LAN UDP discovery responder. Teammates on the same network type the code into **Join Party**. Internet play: run `relay/server.mjs` on any host and set the relay URL on every peer. Host is authoritative: guests send operations, host applies + rebroadcasts, guests converge through the same pure reducer. On join the guest receives a project snapshot. **Show Teammate Activity** toggle renders coloured playheads, selection halos and status text (e.g. `Alex · recording on VO1 · Voiceover`) across the timeline. |
| **Persistence** | `.vshop` project files (JSON): timeline, tracks, clips, FX chains, keyframes, subtitles, assets, canvas settings. **Save** consolidates media into `<project>_media/` next to the `.vshop` and rewrites paths relative so the project folder is self-contained. **Auto-save** writes to `%APPDATA%\VoiceShop\autosave` in the background; on next launch a recovery dialog offers Restore / Discard. |
| **Export** | Offline mix down in an `OfflineAudioContext` using the same FX worklets, with optional **ducking** (voiceover bus envelope drives a gain curve on the original-audio tracks). The WAV is handed to FFmpeg, which trims/concats video clips, fills gaps with black, scales/pads to the chosen canvas, and encodes H.264 + AAC (resolution, fps, CRF or target bitrate, x264 preset, mastering gain, audio-only M4A). Progress is streamed to the UI and can be cancelled. |

---

## 2. Requirements

- **Windows 10/11 x64**
- **Node.js 20+ / npm 10+** (built and verified on Node 24, npm 11)
- No system FFmpeg required — `ffmpeg-static` and `ffprobe-static` are npm dependencies and are unpacked next to the
  app when packaged. You can override either binary in **Settings → Tools** if you prefer a system build.

---

## 3. Run from source (development)

```powershell
cd voiceshop
npm install
npm run dev
```

`npm run dev` starts Vite on `http://localhost:5173`, waits for the port, then launches Electron pointed at it.

Other scripts:

```powershell
npm run typecheck   # tsc --noEmit
npm run build       # typecheck + vite build into dist/
npm start           # build then launch Electron in production mode from dist/
```

---

## 4. Build the Windows .exe and .zip (step-by-step)

### Option A — one command

```powershell
cd voiceshop
powershell -ExecutionPolicy Bypass -File scripts\package-win.ps1
```

The script runs `npm ci` (falls back to `npm install`), `npm run build`, `npm run dist`, then zips the produced
`.exe` artifacts into `release\VoiceShop-1.0.0-win-x64.zip`.

### Option B — manual steps

1. `npm install` — installs Electron, Vite, React, TypeScript, `ws`, `ffmpeg-static`, `ffprobe-static`,
   `electron-builder`.
2. `npm run build` — type-checks (`tsc --noEmit`) and bundles the renderer to `dist/` (relative base so it loads
   from `file://` inside the packaged app).
3. `npm run dist` — runs `electron-builder --win --x64`. Outputs into `release/`:
   - `VoiceShop-1.0.0-x64.exe` — NSIS installer (choose install dir, desktop shortcut, Start-menu entry,
     uninstaller in Apps & Features).
   - `VoiceShop-1.0.0-portable.exe` — portable single-file executable.
4. Zip what you want to ship:
   ```powershell
   Compress-Archive -Path release\*.exe -DestinationPath release\VoiceShop-1.0.0-win-x64.zip
   ```

`electron-builder.yml` packs `dist/**`, `electron/**` and the runtime `node_modules` (`ws`, `ffmpeg-static`,
`ffprobe-static`). The FFmpeg/FFprobe binaries are listed under `asarUnpack` so they stay executable on disk.

### App icon

`electron-builder` falls back to the stock Electron icon when `build/icon.ico` is missing. Drop a 256×256
multi-resolution `.ico` at `build/icon.ico` before running `npm run dist` to brand the installer and window.

### Where the built zip lives

`release\VoiceShop-1.0.0-win-x64.zip` (created by Option A or the `Compress-Archive` line above).

---

## 5. Using VoiceShop

### 5.1 Dubbing workflow

1. **Import media** — toolbar `＋ Media` or Media Pool `+ Import media`. A video places itself on `V1 · Video` and
   its audio on `A1 · Original audio` at the playhead.
2. **Subtitles** — toolbar `＋ Subtitles (.srt/.vtt)`. Cues are placed on `S1 · Subtitles` and start driving the
   teleprompter immediately.
3. **Preview / seek** — Space plays/pauses, Home/End jump, drag the red ruler playhead, `−1s / +1s` buttons nudge.
4. **Arm and record** — Record tab → pick mic → pick the voiceover track → optionally tick countdown/monitor →
   **● Arm & record**. Playback rolls under the countdown so the take lands in sync. The clip appears at the
   playhead where recording started, waveform and all.
5. **Shape the voice** — select the take and use **Inspector → Voice changer / audio FX**, or open **Voice lab**
   for live mic monitoring, then *Apply chain to selected clip*. **▶ Audition with FX** plays the clip in isolation.
6. **Trim / place / keyframe** — drag clips, trim edges, razor tool (`C`) to slice, `Split at playhead`, double-click
   for volume keyframes.
7. **Export** — toolbar **Export ▸**, choose canvas / fps / CRF or bitrate / x264 preset, mix options (original
   audio, voiceover bus, ducking depth, master gain), pick output path. The progress bar runs the audio render
   phase, then FFmpeg. The finished file is revealed in Explorer.

### 5.2 Project files and autosave

- `.vshop` is a JSON document: `{ format: "voiceshop-project", version: 1, savedAt, project }`.
- **Save** consolidates every asset (video copy, extracted audio WAV, thumbnail) into `<name>_media/` next to the
  project file. Move or copy the folder and it opens on another machine.
- **Auto-save** runs while there are unsaved changes, on the interval from Settings (default 30 s, checked every
  3 s), into `%APPDATA%\VoiceShop\autosave\autosave-<projectId>.vshop`. A successful manual Save clears that slot.
- On launch, if any autosave exists, the **Autosave recovery** dialog opens with Restore / Discard per slot.

### 5.3 Party mode

Two transports, picked at the top of the **Party** dialog:

| Mode | When | How it works |
|---|---|---|
| **Internet · WebRTC** (default) | Anywhere — different countries, different networks, no setup | Signalling rides public MQTT-over-WebSocket brokers (EMQX primary, HiveMQ fallback) on a room topic derived from the share code — only the SDP/ICE handshake goes through the broker; project traffic then flows over WebRTC data channels, peer-to-peer when NATs allow and through a public TURN relay when they do not. No account, no port forwarding. |
| **LAN / Relay** | Same network (no internet), or your own relay server | Main-process WebSocket server + UDP discovery on port `47821`, or a room relay (`relay/server.mjs`). |

**Internet party (default):**

1. Host clicks **● Party**, leaves **Connection** on **Internet · WebRTC**, presses **Host Party**. A code like
   `K7M2QX` appears.
2. A teammate anywhere in the world opens **● Party**, types the code, presses **Join Party**.
3. The guest sends `hello`, the host replies with a project snapshot, then edits flow as ops: guest applies
   locally and sends `op-request`, host applies and broadcasts `op` to everyone. Presence is fanned out by the host.
4. **Show Teammate Activity** (on by default) draws each teammate's coloured playhead, name, activity
   (`playing`, `recording on VO2 · Voiceover`, `countdown 2…`) and selection halo.

**LAN party (same network / VPN):**

1. Switch **Connection** to **LAN / Relay**, press **Host Party** — WebSocket server + UDP discovery responder start.
2. Guests pick **LAN / Relay**, type the code, **Join Party**. The guest broadcasts a UDP probe on `47821`, the host
   answers with its WebSocket port, the guest connects and sends `hello`.

**Own relay (optional, LAN / Relay mode):**

1. On any reachable machine with Node.js: `node relay/server.mjs` (or `PORT=9000 node relay/server.mjs`).
2. Enter the URL (`ws://your-host:8787` or `wss://…`) in **Relay URL** on the host and every guest, then host/join.
   The relay just forwards frames between sockets in the same room (`?code=<CODE>`, `MAX_ROOM` default 12).

**What moves between machines:**

- **Timeline state** — every project op: tracks, clips, trims/moves, keyframes, volume, FX chains, subtitles,
  asset metadata, project meta, playhead, selection, presence.
- **Audio bytes** — a take recorded by a guest is pushed to the host automatically (`asset:begin/chunk/end`, base64
  chunks over the same transport, 80 MB cap); any peer missing the bytes asks with `asset:request` and the host
  streams them back. Each peer stores the file under the same asset id and re-attaches its own local paths via
  `media.locate` — no filesystem path ever crosses the wire.
- **Not transferred** — source video files (too large for the data channel). Every peer needs the same video on
  disk; share the source file or the consolidated `<name>_media` folder alongside the `.vshop`.

The default ICE config embeds a free public TURN pool (`openrelay.metered.ca`) so connections succeed even behind
symmetric NAT; replace it with your own TURN credentials in `src/lib/webrtc.ts` for a permanent deployment.

### 5.4 Download video by URL (up to 4K)

Toolbar -> **Download** opens the downloader:

1. Paste one or more video or playlist links (one per line).
2. Pick a quality cap: 4K 2160p (default), 2K 1440p, 1080p, 720p, 480p, or best available.
3. Leave **Playlists** on to pull every entry, or off for a single video.
4. Press **Download**. Progress (engine setup, per-item percent, merge, import) streams live and the
   download can be cancelled.

How it works: the first download fetches `yt-dlp.exe` (~17 MB) from GitHub Releases into
`%APPDATA%\VoiceShop\tools\` (override with **Settings -> Tools -> yt-dlp binary**). yt-dlp pulls the best
video+audio streams up to the chosen cap and merges them to MP4 with the bundled FFmpeg. Finished files are
imported through the same pipeline as **+ Media** (probe, audio WAV, thumbnail, waveform) and dropped at the
playhead on the timeline.

**Share with a friend immediately:** if a Party is live, each downloaded file is pushed to the room the moment
it lands (metadata op + chunked bytes), so the teammate sees the clip and the media on their timeline without
touching anything. Start a Party first, then download.

### 5.5 Notes and comments

Right-panel **Notes** tab pins timestamped comments at the playhead:

- Type a note, **Ctrl+Enter** or **Add note** pins it at the current playhead time.
- Click the time chip on a note to jump the playhead there.
- Double-click a note to edit, the check button marks it resolved (dimmed + strikethrough), **x** deletes it.
- **show resolved** toggles resolved notes in the list.

Notes live in `project.notes`, so they are saved in `.vshop`, autosaved, and synced across a party room via
`note.add` / `note.update` / `note.remove` ops — a teammate's comment appears on your timeline like any
other edit.

### 5.6 Updates and GitHub connection

**Settings -> GitHub**:

- **Repository (owner/name)** — e.g. `yourname/voiceshop`. Used by the updater and publish controls.
- **Personal access token** — needed for private repos and for publishing releases. For a public repo, read-only
  checks work without a token. The token is stored in `%APPDATA%\VoiceShop\settings.json`.
- **Test connection** verifies the repo and (if given) the token, and shows the signed-in user + repo details.
- **Publish release** uploads a built `.exe` as a GitHub Release asset under the tag you choose (creates the
  release if it does not exist, replaces an asset with the same name). That is the release the updater reads.

**Updates**:

- **Check for updates** calls GitHub Releases `releases/latest`, compares semver against the running app
  version, and shows the release notes and asset.
- **Download** streams the installer to `%APPDATA%\VoiceShop\updates\` with a progress bar.
- **Install & restart** launches the NSIS installer with `/S` and quits VoiceShop so it can replace the
  installed copy; a portable `.exe` is opened in Explorer instead.
- With **Check for updates when VoiceShop starts** on and a repo set, a silent check runs ~4 s after launch;
  if a newer release exists a toast appears and an **Update** button shows in the toolbar (opens Settings).

**Connecting the project to GitHub (one-time, no git binary required on this machine):**

1. Create an empty repository on github.com (e.g. `yourname/voiceshop`). Do not add a README or .gitignore.
2. Create a fine-grained or classic token with `repo` (Contents: read/write) scope and paste it into
   **Settings -> GitHub** with `owner/name`, then **Test connection**.
3. To publish the source, upload the folder contents (or use GitHub Desktop / `git init && git add -A && git
   commit && git remote add origin ... && git push` on any machine with git). The repo already contains
   `.gitignore`, `.gitattributes`, `LICENSE` and two workflows:
   - `.github/workflows/build.yml` — typecheck + Vite build on pushes/PRs.
   - `.github/workflows/release.yml` — on a `v*` tag: `npm ci`, `npm run dist`, zip, publish a GitHub Release
     with both `.exe` files. From then on, pushing a tag is all a release needs and the in-app updater picks
     it up.
4. Alternatively publish directly from the app: **Settings -> GitHub -> Publish a release** takes a local
   `release\VoiceShop-1.0.0-x64.exe` and creates the release + asset via the REST API.

---

## 6. Architecture

```
voiceshop/
├─ electron/                  Main process (CommonJS, no build step)
│  ├─ main.cjs                Window, custom vshop:// protocol, all IPC handlers
│  ├─ preload.cjs             contextBridge API → window.vshop
│  ├─ channels.cjs            IPC channel name constants
│  ├─ assets.cjs              Token map + vshop:// request handler (renderer never sees raw paths)
│  ├─ paths.cjs               userData / media / cache / autosave dirs, settings.json
│  ├─ media.cjs               ffmpeg/ffprobe resolution, probe, import, recording WAV, export graph
  ├─ downloader.cjs         yt-dlp bootstrap, URL/playlist download to MP4, progress + cancel
  ├─ github.cjs             GitHub REST: repo test, update check/download/install, release publish
│  ├─ project.cjs             .vshop save/load, consolidation, autosave slots
│  └─ party.cjs               WebSocket host/client relay, UDP discovery (port 47821)
├─ src/
│  ├─ main.tsx / App.tsx      Boot, party wiring, presence broadcast, autosave loop, shortcuts
│  ├─ types.ts                Project/Clip/Track/Asset/FxChain/Op types
│  ├─ state/
│  │  ├─ project.ts           Project factory, pure reducer `applyOp`, clamp helpers, time formatting
│  │  └─ store.ts             Zustand store: project, UI, party, presences, recording, toasts
│  ├─ audio/
│  │  ├─ fx-processor.js      AudioWorklet DSP (pitch, formant, EQ, denoise, robot, radio) — raw-imported
│  │  ├─ engine.ts            Live AudioContext engine, FX chain factory, mic monitor, gain envelopes, peaks
│  │  ├─ render.ts            OfflineAudioContext mixdown, ducking curve, WAV encoder, video clip list
│  │  └─ presets.ts           FX defaults + 10 presets + clamping
│  ├─ lib/
│  │  ├─ importer.ts          Ingest/place assets, subtitle application
│  │  ├─ subtitles.ts         SRT/VTT parser, active/next cue lookup
│  │  ├─ playback.ts          play/pause/seek tied to the engine
│  │  ├─ persist.ts           save/open/autosave/recovery + project hydration
│  │  ├─ presence.ts          Deterministic peer colours
│  │  ├─ mic.ts               Device enumeration, recorder MIME pick
│  │  ├─ client.ts            Stable per-window CLIENT_ID
│  │  ├─ partyBus.ts          One message bus over both transports
│  │  ├─ webrtc.ts            MQTT signalling + RTCPeerConnection + data channels (internet party)
│  │  ├─ assetsSync.ts         Audio asset push/request over the party transport
  │  (now streams video and audio chunks both ways)
│  │  └─ assetMeta.ts          Strip machine-local paths from asset ops
│  ├─ components/             TitleBar, Toolbar, MediaPool, Preview, Inspector, FxEditor, VoiceLab,
│  │                          RecordingPanel, RightPanel, Timeline, PartyPanel, ExportDialog,
│  │                          SettingsDialog, RecoveryDialog, StatusBar, Toasts
  │                          NotesPanel, DownloadDialog (new tabs/dialogs)
│  └─ styles.css              Dark NLE theme
├─ relay/server.mjs           Optional internet relay (room broadcast, zero state)
├─ scripts/package-win.ps1    One-command install → build → package → zip
├─ index.html                 CSP + mount point
├─ vite.config.ts / tsconfig.json / electron-builder.yml / package.json
```

### Audio data model

- Every asset with audio gets a 48 kHz stereo 16-bit WAV derivative (`audioPath`) produced by FFmpeg at import or
  recording-save time. The live engine and the offline renderer both decode that same WAV, so preview and export
  are sample-identical.
- Timeline time is seconds. Clips carry `start`, `duration`, `inPoint` (source offset), `gain` (0–2) and
  `keyframes[]` (`t` relative to clip start, `v` gain 0–2). Gain envelopes are written onto `GainNode.gain` via
  `setValueAtTime` + `linearRampToValueAtTime`, both live and offline.
- FX chain per clip: `{ preset, pitch, formant, eqLow, eqMid, eqHigh, denoise, robot, radio, gainDb, bypass }`.
  Parameters are sent to the worklet as a `processorOptions.params` message for offline renders (so they are
  guaranteed applied before `startRendering`) and over `MessagePort` for live changes.
- Ducking: `renderMix` first renders the voiceover bus alone, measures a 20 ms RMS envelope with an asymmetric
  attack/release smoother, converts to a gain curve `10^(duckDb·env/20)`, then renders the full mix applying that
  curve to original-audio track clips via `setValueCurveAtTime`.

### Export video graph

`buildVideoClipList` walks video-track clips in order and inserts `{gap: true}` entries for silence/gaps.
`electron/media.cjs` builds an FFmpeg `filter_complex`:

```
[i:v]trim=start=IN:end=OUT,setpts=PTS-STARTPTS,scale=W:H:force_original_aspect_ratio=decrease,
     pad=W:H:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=FPS[vi]
...concat=n=N:v=1:a=0[vout]
```

Gaps use `-f lavfi -t dur -i color=c=black:s=WxH:r=FPS`. The rendered WAV is muxed as AAC 256 kbps, video as
libx264 `yuv420p` with `+faststart`, `-shortest`.

### Security posture

- `contextIsolation: true`, `nodeIntegration: false`, sandbox off only so the preload can require Electron.
- The renderer never sees filesystem paths it can open: media is fetched only through `vshop://asset/<token>`
  where the token→path map lives in the main process and is minted on user-initiated import/load.
- Strict CSP in `index.html`; `node_modules` not exposed to page scripts.
- External links open in the system browser; in-app navigation is locked to the dev server (dev) or local file.

---

## 7. Verification checklist (what was run on this build)

- `npx tsc --noEmit` — clean.
- `vite build` — clean bundle (`dist/assets/*.js` ~242 kB, CSS ~25 kB).
- Electron smoke launch — window renders, no renderer console errors.
- Main-process pipeline — generated a 3 s 640×360 test MP4 + 2 s WAV with bundled FFmpeg, imported both through
  the real `media.importFiles` IPC (probe metadata, audio extraction, thumbnail, 1200-point waveform envelope),
  placed them on the timeline, added SRT cues, applied a Robot preset at −5 st… exported an MP4 verified by
  FFprobe (`h264 640×360` + `aac`, duration 3.000 s).
- Save → consolidate → reload — `.vshop` written with `<name>_media/` copies, loaded back with relative paths
  resolved, waveform peaks restored, subtitle cues intact.
- Autosave slot written and cleared; recovery dialog lists slots.
- **Internet party (WebRTC over MQTT signalling)** — two separate Electron processes: host published a code,
  a guest in another process joined through the public broker handshake, data channel opened, presence appeared on
  the host roster, guest ops (`project.meta` rename) round-tripped host → broadcast → guest, and both stores
  converged on the new name.
- **Received-asset store** — `media.saveReceived` + `media.locate` verified with a generated WAV (stored under
  the shared asset id, 1 s / 48 kHz) and an MP3 (stored as `.mp3` with an extracted `.wav` derivative).
- LAN party — two separate Electron processes: host started, guest discovered via UDP broadcast, connected over
  WebSocket, exchanged `hello` → `pong`; peer list updated with the guest's name; disconnect cleaned the roster.
- Relay — `relay/server.mjs` started on a test port, two `ws` clients in the same room exchanged a frame.
- **Windows packaging** — `npm run build` + `electron-builder --win --x64` produced
  `release/VoiceShop-1.0.0-x64.exe` (NSIS, 185.6 MB) and `release/VoiceShop-1.0.0-portable.exe` (185.4 MB);
  `release/VoiceShop-1.0.0-win-x64.zip` (371 MB) archives both. `app.asar` verified to contain `dist/`,
  `electron/main.cjs`, `node_modules/ws`, and the unpacked `ffmpeg.exe` / `ffprobe.exe` pair; the packaged
  `win-unpacked/VoiceShop.exe` was launched and stayed alive with no startup crash.
- **URL downloader** - `downloader.downloadVideo` fetched yt-dlp.exe (17 MB) from GitHub on first run, downloaded a
  test MP4 (960x540, 5 s, video+audio), merged/imported it through `media.importMedia` into the media store and
  reported progress (`download` percent, `import` stage); `media.locate` resolves the stored asset.
- **GitHub REST / update check** - `github.test` read a public repo and `github.checkUpdate` returned the latest
  release tag + semver compare against the running app version.
- **Party transfer code** - asset ops carry metadata only; bytes stream as `asset:begin/chunk/end` (video or audio,
  48 KB raw chunks, 4 GB video cap) through `media.readChunk` / `receiveBegin` / `receiveChunk` / `receiveFinish`;
  `media.locate` now resolves imported ids (`asset_<hash>`) as well as received ids (`<id>.ext`).
---

## 8. Known limits (named, not hidden)

- **Video files travel in party mode up to 4 GB per asset.** Assets (video + audio) are streamed in 48 KB
  chunks over the party transport; a 4K file that big will take a while over a data channel. Files over the cap
  must be shared manually on disk.
- **Internet signalling uses public MQTT brokers** (EMQX, HiveMQ) on a room topic derived from the share code; the
  handshake is not end-to-end encrypted beyond TLS to the broker, and the default TURN pool is a free public one.
  For a permanent or private deployment, run your own broker/TURN and update `src/lib/webrtc.ts`.
- **yt-dlp is fetched on first download** from its official GitHub release (or set a path in Settings -> Tools).
  Some sites may require a browser cookie or change extraction; update `yt-dlp.exe` by deleting it from
  `%APPDATA%\VoiceShop\tools\` so it re-downloads.
- **Update checks read GitHub Releases.** With no repository configured in Settings the check is skipped; the
  NSIS installer is launched with `/S` (silent) and takes over after VoiceShop quits.
- **One video track is rendered per export at a time** in track order; overlapping video clips on different video
  tracks are concatenated in timeline order rather than composited with alpha/PiP.
- **Formant shifting is a moving peaking-filter bank** (four resonant peaks scaled in frequency), not a true LPC
  formant tracker. It reads convincingly as "bigger/smaller head" but is an approximation.
- **Denoise is an adaptive downward expander/gate**, not a spectral noise reduction.
- **Pitch shifting is a dual-tap delay-line granular shifter** — good for speech and character work, some
  artefacting on sustained musical tones.
- **Project undo/redo is not implemented** (Delete removes the selected clip; re-import/re-record recovers).
- The NSIS installer is not code-signed, so Windows SmartScreen may show the standard "unknown publisher" prompt.

---

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| `npm run dist` fails: `Cannot create symbolic link ... winCodeSign\...\darwin\10.12\lib\libcrypto.dylib` | Windows is blocking 7-Zip from creating symlinks inside electron-builder's cache (needs the "Create symbolic links" privilege). Enable **Settings → System → For developers → Developer Mode** or run the terminal as Administrator once, then re-run `npm run dist`. The darwin part of `winCodeSign` is never used on Windows — the error is purely the extractor. |
| `FFmpeg missing` in status bar | Settings → Tools → set absolute paths to `ffmpeg.exe` / `ffprobe.exe`. |
| Microphone list says "Microphone 1/2" | Labels appear after the first permission grant; open the mic once (Voice lab or Record) and the list refreshes. |
| No sound while monitoring | Use headphones; the monitor gain is muted until "Monitor with FX" is on. Check Windows input device + mute. |
| Party join times out on LAN | Same subnet? Allow UDP 47821 + the TCP port shown in the Party panel through Windows Firewall, or use the relay. |
| Export fails at FFmpeg with filter error | Make sure every video clip's asset still exists on disk (`<project>_media` intact); re-import if a source was moved. |
| Blank video preview | Focus the playhead over a video clip; the preview only shows the video track clip under the playhead. |
