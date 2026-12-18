import React, { useEffect, useState } from 'react';
import { useStore } from '../state/store';

type CheckResult = {
  current: string;
  latest: string;
  tag?: string;
  name?: string;
  notes?: string;
  publishedAt?: string;
  htmlUrl?: string;
  message?: string;
  updateAvailable: boolean;
  asset: { name: string; size: number; url: string } | null;
};

export default function SettingsDialog() {
  const settings = useStore((s) => s.settings);
  const tools = useStore((s) => s.tools);
  const setUI = useStore((s) => s.setUI);
  const toast = useStore((s) => s.toast);
  const setSettings = useStore((s) => s.setSettings);
  const setParty = useStore((s) => s.setParty);
  const setUpdateInfo = useStore((s) => s.setUpdateInfo);

  const [name, setName] = useState(settings.userName || 'Creator');
  const [ffmpegPath, setFfmpegPath] = useState(settings.ffmpegPath || '');
  const [ffprobePath, setFfprobePath] = useState(settings.ffprobePath || '');
  const [ytDlpPath, setYtDlpPath] = useState(settings.ytDlpPath || '');
  const [relayUrl, setRelayUrl] = useState(settings.relayUrl || '');
  const [autosaveSeconds, setAutosaveSeconds] = useState(settings.autosaveSeconds || 30);

  const [githubRepo, setGithubRepo] = useState(settings.githubRepo || '');
  const [githubToken, setGithubToken] = useState(settings.githubToken || '');
  const [autoUpdate, setAutoUpdate] = useState(settings.autoUpdate !== false);

  const [ghStatus, setGhStatus] = useState<string>('');
  const [ghBusy, setGhBusy] = useState(false);
  const [ghUser, setGhUser] = useState<{ login: string } | null>(null);
  const [ghRepoInfo, setGhRepoInfo] = useState<{ fullName: string; htmlUrl: string; isPrivate: boolean; defaultBranch: string } | null>(null);
  const [ghError, setGhError] = useState<string>('');

  const [releaseFile, setReleaseFile] = useState('');
  const [releaseTag, setReleaseTag] = useState(`v${settings.appVersion || '1.0.0'}`);
  const [releaseNotes, setReleaseNotes] = useState('');
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishStage, setPublishStage] = useState('');

  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checkError, setCheckError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [dlPct, setDlPct] = useState(0);
  const [downloaded, setDownloaded] = useState<{ file: string; size: number } | null>(null);

  const close = () => setUI({ showSettings: false });

  useEffect(() => {
    const offPublish = window.vshop.github.onPublishProgress((p) => {
      const pct = Number(p.percent) || 0;
      setPublishStage(p.stage === 'release' ? 'Creating release…' : p.stage === 'upload' ? `Uploading installer… ${pct}%` : 'Published.');
    });
    const offUpdate = window.vshop.updater.onProgress((p) => setDlPct(Math.max(0, Math.min(100, Number(p.percent) || 0))));
    return () => {
      offPublish();
      offUpdate();
    };
  }, []);

  const persist = async (): Promise<boolean> => {
    try {
      const res = await window.vshop.settings.set({
        userName: name.trim() || 'Creator',
        ffmpegPath: ffmpegPath.trim(),
        ffprobePath: ffprobePath.trim(),
        ytDlpPath: ytDlpPath.trim(),
        relayUrl: relayUrl.trim(),
        autosaveSeconds: Math.max(10, Math.min(600, Number(autosaveSeconds) || 30)),
        githubRepo: githubRepo.trim(),
        githubToken: githubToken.trim(),
        autoUpdate,
      });
      setSettings(res.settings, res.tools);
      setParty({ selfName: res.settings.userName, relayUrl: res.settings.relayUrl });
      return true;
    } catch (err) {
      toast(`Could not save settings: ${(err as Error).message}`, 'error');
      return false;
    }
  };

  const save = async () => {
    if (await persist()) {
      toast('Settings saved.', 'success');
      close();
    }
  };

  const testGithub = async () => {
    setGhError('');
    setGhStatus('');
    setGhUser(null);
    setGhRepoInfo(null);
    if (!githubRepo.trim()) {
      setGhError('Enter the repo as owner/name first.');
      return;
    }
    setGhBusy(true);
    try {
      if (!(await persist())) return;
      const res = await window.vshop.github.test({ repo: githubRepo.trim(), token: githubToken.trim() || undefined });
      setGhUser(res.user);
      setGhRepoInfo(res.repo);
      setGhStatus(`Connected to ${res.repo.fullName}${res.repo.isPrivate ? ' (private)' : ''} · branch ${res.repo.defaultBranch}`);
    } catch (err) {
      setGhError((err as Error).message);
    } finally {
      setGhBusy(false);
    }
  };

  const pickReleaseFile = async () => {
    const file = await window.vshop.dialog.pickFile({
      title: 'Pick the built VoiceShop installer (.exe)',
      filters: [{ name: 'Windows executable', extensions: ['exe'] }],
    });
    if (file) setReleaseFile(file);
  };

  const publish = async () => {
    if (!releaseFile) {
      toast('Pick the built .exe to publish first.', 'info');
      return;
    }
    if (!githubToken.trim()) {
      toast('Add a GitHub token to publish releases.', 'info');
      return;
    }
    setPublishBusy(true);
    setPublishStage('Saving settings…');
    if (!(await persist())) {
      setPublishBusy(false);
      return;
    }
    try {
      const res = await window.vshop.github.publish({
        repo: githubRepo.trim(),
        token: githubToken.trim(),
        file: releaseFile,
        tag: releaseTag.trim(),
        notes: releaseNotes.trim(),
      });
      toast(`Published ${res.tag} → ${res.assetName}`, 'success');
      setCheck(null);
    } catch (err) {
      toast(`Publish failed: ${(err as Error).message}`, 'error');
    } finally {
      setPublishBusy(false);
      setPublishStage('');
    }
  };

  const checkNow = async () => {
    setCheckError('');
    setCheck(null);
    if (!githubRepo.trim()) {
      setCheckError('Set the GitHub repo (owner/name) first — the updater reads its Releases.');
      return;
    }
    setChecking(true);
    try {
      const res = await window.vshop.updater.check({ repo: githubRepo.trim(), token: githubToken.trim() || undefined });
      setCheck(res);
      setUpdateInfo({
        current: res.current,
        latest: res.latest,
        updateAvailable: res.updateAvailable,
        notes: res.notes,
        htmlUrl: res.htmlUrl,
        asset: res.asset,
      });
    } catch (err) {
      setCheckError((err as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const downloadAndInstall = async () => {
    if (!check?.asset) return;
    setDownloading(true);
    setDlPct(0);
    setDownloaded(null);
    try {
      const res = await window.vshop.updater.download({ url: check.asset.url, name: check.asset.name });
      setDownloaded(res);
      toast(`Update ${check.latest} downloaded.`, 'success');
    } catch (err) {
      toast(`Update download failed: ${(err as Error).message}`, 'error');
    } finally {
      setDownloading(false);
    }
  };

  const install = async () => {
    if (!downloaded) return;
    try {
      const res = await window.vshop.updater.install({ file: downloaded.file });
      toast(res.installer ? 'Installer launched — VoiceShop will relaunch when done.' : 'Opened the downloaded build.', 'success');
    } catch (err) {
      toast(`Install failed: ${(err as Error).message}`, 'error');
    }
  };

  const fmtMB = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal settings-modal">
        <div className="modal-head">
          <span>Settings</span>
          <button className="icon-btn" onClick={close}>×</button>
        </div>
        <div className="modal-body">
          <div className="settings-section-title">General</div>
          <label className="field">
            <span>Your display name (party mode)</span>
            <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Autosave interval (seconds)</span>
            <input type="number" min={10} max={600} value={autosaveSeconds} onChange={(e) => setAutosaveSeconds(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Default relay URL (optional, LAN/relay mode)</span>
            <input value={relayUrl} placeholder="wss://relay.example.com" onChange={(e) => setRelayUrl(e.target.value)} />
          </label>

          <div className="settings-section-title">Tools</div>
          <label className="field">
            <span>FFmpeg binary override (blank = bundled)</span>
            <input value={ffmpegPath} placeholder={tools.ffmpeg || 'not found'} onChange={(e) => setFfmpegPath(e.target.value)} />
          </label>
          <label className="field">
            <span>FFprobe binary override (blank = bundled)</span>
            <input value={ffprobePath} placeholder={tools.ffprobe || 'not found'} onChange={(e) => setFfprobePath(e.target.value)} />
          </label>
          <label className="field">
            <span>yt-dlp binary override (blank = auto-download on first use)</span>
            <input value={ytDlpPath} placeholder="auto" onChange={(e) => setYtDlpPath(e.target.value)} />
          </label>
          <div className="settings-tools">
            <div><span className="dim">FFmpeg</span> <span className="mono small">{tools.ffmpeg || 'missing'}</span></div>
            <div><span className="dim">FFprobe</span> <span className="mono small">{tools.ffprobe || 'missing'}</span></div>
            {tools.error ? <div className="error-text small">{tools.error}</div> : null}
          </div>

          <div className="settings-section-title">GitHub</div>
          <label className="field">
            <span>Repository (owner/name)</span>
            <input
              value={githubRepo}
              placeholder="yourname/voiceshop"
              spellCheck={false}
              onChange={(e) => setGithubRepo(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Personal access token (repo scope — for private repos and publishing releases)</span>
            <input
              type="password"
              value={githubToken}
              placeholder="ghp_… (leave blank for public reads)"
              spellCheck={false}
              onChange={(e) => setGithubToken(e.target.value)}
            />
          </label>
          <div className="settings-action-row">
            <button className="btn small" disabled={ghBusy} onClick={() => void testGithub()}>
              {ghBusy ? 'Testing…' : 'Test connection'}
            </button>
            {ghRepoInfo ? (
              <button
                className="btn small ghost"
                onClick={() => window.open(ghRepoInfo.htmlUrl, '_blank')}
              >
                Open on GitHub
              </button>
            ) : null}
          </div>
          {ghStatus ? <div className="ok-text small">{ghStatus}</div> : null}
          {ghError ? <div className="error-text small">{ghError}</div> : null}

          <div className="settings-subhead">Publish a release from this build</div>
          <div className="settings-release-grid">
            <label className="field">
              <span>Installer (.exe)</span>
              <div className="input-row">
                <input value={releaseFile} placeholder="release\VoiceShop-1.0.0-x64.exe" onChange={(e) => setReleaseFile(e.target.value)} />
                <button className="btn small" onClick={() => void pickReleaseFile()}>Browse…</button>
              </div>
            </label>
            <label className="field">
              <span>Tag</span>
              <input value={releaseTag} onChange={(e) => setReleaseTag(e.target.value)} placeholder="v1.0.1" />
            </label>
          </div>
          <label className="field">
            <span>Release notes</span>
            <textarea rows={2} value={releaseNotes} placeholder="What changed in this build…" onChange={(e) => setReleaseNotes(e.target.value)} />
          </label>
          <div className="settings-action-row">
            <button className="btn small primary" disabled={publishBusy || !githubToken.trim() || !githubRepo.trim() || !releaseFile} onClick={() => void publish()}>
              {publishBusy ? 'Publishing…' : 'Publish release'}
            </button>
            {publishStage ? <span className="dim small">{publishStage}</span> : null}
          </div>

          <div className="settings-subhead">Updates</div>
          <label className="check-inline small">
            <input type="checkbox" checked={autoUpdate} onChange={(e) => setAutoUpdate(e.target.checked)} />
            <span className="dim">Check for updates when VoiceShop starts</span>
          </label>
          <div className="settings-action-row">
            <button className="btn small" disabled={checking} onClick={() => void checkNow()}>
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
            <span className="dim small">Installed version {settings.appVersion || '1.0.0'}</span>
          </div>
          {checkError ? <div className="error-text small">{checkError}</div> : null}
          {check ? (
            <div className="update-box">
              {check.updateAvailable && check.asset ? (
                <>
                  <div className="update-head">
                    <strong>Update available: {check.latest}</strong>
                    <span className="dim small">{fmtMB(check.asset.size)} · {check.asset.name}</span>
                  </div>
                  {check.notes ? <pre className="update-notes small">{check.notes.slice(0, 600)}</pre> : null}
                  {!downloaded && !downloading ? (
                    <button className="btn small primary" onClick={() => void downloadAndInstall()}>Download {check.latest}</button>
                  ) : null}
                  {downloading ? (
                    <div className="dl-progress">
                      <div className="dl-progress-head"><span>Downloading update…</span><span className="mono">{dlPct}%</span></div>
                      <div className="progress-track"><div className="progress-fill" style={{ width: `${dlPct}%` }} /></div>
                    </div>
                  ) : null}
                  {downloaded ? (
                    <div className="settings-action-row">
                      <button className="btn small primary" onClick={() => void install()}>Install &amp; restart</button>
                      <span className="dim small mono">{downloaded.file}</span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="dim small">
                  {check.message || `You're on the latest version (${check.current}).`}
                </div>
              )}
              {check.htmlUrl ? (
                <button className="btn small ghost" onClick={() => window.open(check.htmlUrl!, '_blank')}>Release page</button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" onClick={() => void save()}>Save settings</button>
        </div>
      </div>
    </div>
  );
}
