import { computePeaks, getEngine } from '../audio/engine';
import { parseSubtitles } from './subtitles';
import { cuesEnd } from './subtitles';
import { KIND_COLORS, makeClip, makeTrack } from '../state/project';
import { useStore } from '../state/store';
import { shareAsset } from './assetsSync';
import type { Asset, Clip } from '../types';

/** Decode audio, compute a waveform envelope and register the asset. */
export async function ingestAssets(assets: Asset[], opts?: { silent?: boolean }): Promise<Asset[]> {
  const engine = getEngine();
  const store = useStore.getState();
  const ready: Asset[] = [];
  for (const asset of assets) {
    let peaks: number[] | undefined;
    if (asset.audioUrl) {
      try {
        const buffer = await engine.decode(asset);
        peaks = computePeaks(buffer, 1200);
      } catch (err) {
        console.warn('[voiceshop] could not decode', asset.name, err);
      }
    }
    const next: Asset = { ...asset, peaks };
    ready.push(next);
    if (opts?.silent) continue;
    const existing = useStore.getState().project.assets.find((a) => a.id === next.id);
    if (!existing) {
      store.dispatch({ t: 'asset.add', asset: next });
    } else if (peaks && !existing.peaks) {
      store.dispatch({ t: 'asset.update', id: next.id, patch: { peaks } });
    }
  }
  return ready;
}

export async function importFromDialog(): Promise<Asset[]> {
  const files = await window.vshop.dialog.openMedia();
  if (!files.length) return [];
  const store = useStore.getState();
  const { assets, errors } = await window.vshop.media.importFiles(files);
  for (const err of errors) store.toast(`Import failed: ${err.error}`, 'error');
  const ready = await ingestAssets(assets);
  for (const asset of ready) shareAsset(asset);
  return ready;
}

/**
 * Drop an imported asset onto the timeline.
 *  - video  -> video track (+ an original-audio clip on the original track)
 *  - audio  -> the armed voiceover track, falling back to the first voice track
 */
export function placeAsset(asset: Asset, at: number | null = null): Clip[] {
  const store = useStore.getState();
  const { project, ui, dispatch } = store;
  const t = Math.max(0, at ?? ui.playhead);
  const made: Clip[] = [];

  if (asset.kind === 'video') {
    const videoTrack = project.tracks.find((tr) => tr.kind === 'video' && !tr.locked);
    if (videoTrack && asset.hasVideo) {
      const clip = makeClip({
        trackId: videoTrack.id,
        assetId: asset.id,
        kind: 'video',
        name: asset.name,
        start: t,
        duration: Math.max(0.5, asset.duration || 5),
        inPoint: 0,
        color: KIND_COLORS.video,
      });
      dispatch({ t: 'clip.add', clip });
      made.push(clip);
    }
    if (asset.hasAudio && asset.audioUrl) {
      const audioTrack = project.tracks.find((tr) => tr.kind === 'original' && !tr.locked);
      if (audioTrack) {
        const clip = makeClip({
          trackId: audioTrack.id,
          assetId: asset.id,
          kind: 'audio',
          name: `${asset.name} · original audio`,
          start: t,
          duration: Math.max(0.5, asset.duration || 5),
          inPoint: 0,
          color: KIND_COLORS.original,
        });
        clip.fx.bypass = true;
        dispatch({ t: 'clip.add', clip });
        made.push(clip);
      }
    }
    return made;
  }

  const voiceTracks = project.tracks.filter((tr) => tr.kind === 'voice' && !tr.locked);
  const target = voiceTracks.find((tr) => tr.armed) ?? voiceTracks[0];
  if (!target) {
    store.toast('No voiceover track available. Add a track in the timeline first.', 'error');
    return made;
  }
  const clip = makeClip({
    trackId: target.id,
    assetId: asset.id,
    kind: 'audio',
    name: asset.name,
    start: t,
    duration: Math.max(0.1, asset.duration || 1),
    inPoint: 0,
    color: KIND_COLORS.voice,
  });
  dispatch({ t: 'clip.add', clip });
  made.push(clip);
  return made;
}

/** Parse SRT/VTT text and push it onto the subtitle track. */
export function applySubtitleText(text: string, sourceName?: string): number {
  const store = useStore.getState();
  const cues = parseSubtitles(text);
  if (!cues.length) {
    store.toast('No cues found in that subtitle file.', 'error');
    return 0;
  }
  const { project, dispatch } = store;
  let subTrack = project.tracks.find((tr) => tr.kind === 'subtitle');
  if (!subTrack) {
    subTrack = makeTrack('subtitle', 'S1 · Subtitles');
    dispatch({ t: 'track.add', track: subTrack });
  }
  const existing = project.clips.find((c) => c.kind === 'subtitle');
  const end = Math.max(cuesEnd(cues), 0.5);
  if (existing) {
    dispatch({ t: 'subtitle.set', clipId: existing.id, cues });
    dispatch({ t: 'clip.update', id: existing.id, patch: { duration: end, name: sourceName || existing.name } });
  } else {
    const clip = makeClip({
      trackId: subTrack.id,
      kind: 'subtitle',
      name: sourceName || 'Subtitles',
      start: 0,
      duration: end,
      inPoint: 0,
      cues,
      color: KIND_COLORS.subtitle,
    });
    dispatch({ t: 'clip.add', clip });
  }
  const st = useStore.getState();
  st.setUI({ teleprompter: true });
  return cues.length;
}
