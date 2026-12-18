import { getEngine } from '../audio/engine';
import { projectDuration } from '../state/project';
import { useStore } from '../state/store';

let rafId = 0;
let seeking = false;
let scrubbing: { wasPlaying: boolean } | null = null;

function startLoop() {
  cancelAnimationFrame(rafId);
  const tick = () => {
    const s = useStore.getState();
    if (!s.ui.playing) return;
    // While a seek/restart is in flight the engine reports its old offset;
    // hold the playhead where the user dropped it instead of snapping back.
    if (seeking) {
      rafId = requestAnimationFrame(tick);
      return;
    }
    const engine = getEngine();
    const t = engine.currentTime();
    const end = projectDuration(s.project);
    if (t >= end + 0.05 || end <= 0) {
      engine.stop();
      s.setUI({ playing: false, playhead: Math.max(0, end) });
      return;
    }
    s.setUI({ playhead: t });
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

export function pausePlayback(): void {
  const s = useStore.getState();
  if (!s.ui.playing) return;
  seeking = false;
  const t = getEngine().stop();
  s.setUI({ playing: false, playhead: t });
  cancelAnimationFrame(rafId);
}

export async function play(from?: number): Promise<void> {
  const s = useStore.getState();
  const end = projectDuration(s.project);
  if (end <= 0.01) {
    s.toast('Timeline is empty — import media or record first.', 'info');
    return;
  }
  let start = from ?? s.ui.playhead;
  if (start >= end - 0.02 || start < 0) start = 0;
  seeking = false;
  if (s.ui.playing) getEngine().stop();
  s.setUI({ playing: true, playhead: start });
  await getEngine().start(s.project, start);
  const after = useStore.getState();
  if (after.ui.playing) startLoop();
}

export function togglePlayback(): void {
  const s = useStore.getState();
  if (s.ui.playing) pausePlayback();
  else void play();
}

/**
 * Jump the playhead. While playing the engine is stopped and restarted at the
 * new position once; the playhead tick is held until the restart commits so
 * the old engine offset cannot pull the playhead backwards.
 */
export function seek(seconds: number): void {
  const s = useStore.getState();
  const t = Math.max(0, seconds);
  if (!s.ui.playing) {
    s.setUI({ playhead: t });
    return;
  }
  const engine = getEngine();
  seeking = true;
  engine.stop();
  s.setUI({ playhead: t });
  void engine
    .start(s.project, t)
    .catch(() => {})
    .finally(() => {
      seeking = false;
    });
  startLoop();
}

/**
 * Scrub session used by the timeline ruler.
 *
 * Dragging the playhead while playing must not restart the audio engine on
 * every pointer move — that overlaps audio sources (stutter/repeat) and turns
 * the preview into a seek storm. Instead audio stops for the duration of the
 * drag and restarts once at the final position on release.
 */
export function scrubBegin(seconds: number): void {
  const s = useStore.getState();
  if (scrubbing) return;
  const t = Math.max(0, seconds);
  const wasPlaying = s.ui.playing;
  scrubbing = { wasPlaying };
  if (wasPlaying) {
    cancelAnimationFrame(rafId);
    getEngine().stop();
    s.setUI({ playing: false, playhead: t });
  } else {
    s.setUI({ playhead: t });
  }
}

export function scrubMove(seconds: number): void {
  useStore.getState().setUI({ playhead: Math.max(0, seconds) });
}

export function scrubEnd(seconds: number): void {
  const s = useStore.getState();
  const t = Math.max(0, seconds);
  const wasPlaying = scrubbing?.wasPlaying ?? false;
  scrubbing = null;
  if (wasPlaying) {
    void play(t);
  } else {
    s.setUI({ playhead: t });
  }
}
