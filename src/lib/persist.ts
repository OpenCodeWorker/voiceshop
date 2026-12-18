import { computePeaks, getEngine } from '../audio/engine';
import { useStore } from '../state/store';
import type { Asset, Project } from '../types';

/** Strip runtime-only URL tokens before the project hits disk. */
export function stripTransient(project: Project): Project {
  return {
    ...project,
    assets: project.assets.map((asset) => {
      const { url, audioUrl, thumbUrl, ...rest } = asset;
      void url;
      void audioUrl;
      void thumbUrl;
      return rest;
    }),
  };
}

/**
 * Re-mint vshop:// URLs for every stored asset and rebuild any missing
 * waveform envelope. Called after loading a project file or an autosave.
 */
export async function hydrateProject(project: Project): Promise<Project> {
  const engine = getEngine();
  const paths: string[] = [];
  for (const asset of project.assets) {
    for (const p of [asset.path, asset.audioPath, asset.thumbPath]) {
      if (p) paths.push(p);
    }
  }
  let map: Record<string, string | null> = {};
  try {
    map = await window.vshop.media.resolveUrls(paths);
  } catch {
    map = {};
  }

  const assets: Asset[] = [];
  for (const asset of project.assets) {
    const next: Asset = {
      ...asset,
      url: asset.path ? map[asset.path] ?? asset.url ?? null : null,
      audioUrl: asset.audioPath ? map[asset.audioPath] ?? asset.audioUrl ?? null : null,
      thumbUrl: asset.thumbPath ? map[asset.thumbPath] ?? asset.thumbUrl ?? null : null,
    };
    if (!next.peaks && next.audioUrl) {
      try {
        const buffer = await engine.decode(next);
        next.peaks = computePeaks(buffer, 1200);
      } catch (err) {
        console.warn('[voiceshop] waveform rebuild failed', next.name, err);
      }
    }
    assets.push(next);
  }
  return { ...project, notes: project.notes || [], assets };
}

export async function saveProject(saveAs = false): Promise<boolean> {
  const st = useStore.getState();
  let file = st.projectPath;
  if (!file || saveAs) {
    file = await window.vshop.dialog.saveProject(st.project.name || 'Untitled');
    if (!file) return false;
  }
  try {
    const res = await window.vshop.project.save({
      file,
      project: stripTransient(st.project),
      consolidate: true,
    });
    const after = useStore.getState();
    after.markSaved(res.path, res.savedAt);
    after.toast(`Saved ${res.path.split(/[\\/]/).pop()}`, 'success');
    // The project on disk is now authoritative; its autosave slot is stale.
    if (after.lastAutosaveSlot) {
      await window.vshop.project.clearAutosave(after.lastAutosaveSlot).catch(() => false);
      useStore.setState({ lastAutosaveSlot: null });
    }
    return true;
  } catch (err) {
    useStore.getState().toast(`Save failed: ${(err as Error).message}`, 'error');
    return false;
  }
}

export async function openProject(): Promise<void> {
  try {
    const file = await window.vshop.dialog.openProject();
    if (!file) return;
    const loaded = await window.vshop.project.load(file);
    const hydrated = await hydrateProject(loaded.project);
    const st = useStore.getState();
    st.replaceProject(hydrated, loaded.path, false);
    useStore.setState({ savedAt: loaded.savedAt });
    st.toast(`Opened ${file.split(/[\\/]/).pop()}`, 'success');
  } catch (err) {
    useStore.getState().toast(`Could not open project: ${(err as Error).message}`, 'error');
  }
}

export async function autosaveNow(): Promise<void> {
  const st = useStore.getState();
  if (!st.dirty) return;
  try {
    const res = await window.vshop.project.autosave({ project: stripTransient(st.project) });
    useStore.setState({ lastAutosaveAt: res.savedAt, lastAutosaveSlot: res.slot });
  } catch (err) {
    console.warn('[voiceshop] autosave failed', err);
  }
}

export async function restoreAutosave(slot: string): Promise<void> {
  const st = useStore.getState();
  const read = await window.vshop.project.readAutosave(slot);
  const hydrated = await hydrateProject(read.project);
  st.replaceProject(hydrated, null, true);
  useStore.setState({ lastAutosaveSlot: slot });
  st.setUI({ showRecovery: false });
  st.toast('Autosave restored — save it to a project file.', 'success');
}

export async function discardAutosave(slot: string): Promise<void> {
  await window.vshop.project.clearAutosave(slot);
  useStore.getState().toast('Autosave discarded.', 'info');
}
