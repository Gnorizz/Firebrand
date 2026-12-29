export type MoveSoundKind =
  | 'move'
  | 'capture'
  | 'promotion'
  | 'castle'
  | 'check'
  | 'gameEnd'
  | 'illegal';

const SOUND_FILES: Partial<Record<MoveSoundKind, string>> = {
  move: '/assets/aistudio/chess-com-piece-move_57bcddf8.mp3',
  capture: '/assets/aistudio/chess-com-capture-piece-sound_0068973d.mp3',
  promotion: '/assets/aistudio/chess-com-promotion-sound_91bc4934.mp3',
  check: '/assets/aistudio/chess-com-check-sound_a80419f6.mp3',
};

const audioCache = new Map<MoveSoundKind, HTMLAudioElement>();
let audioContext: AudioContext | null = null;

function playAudioFile(kind: MoveSoundKind): boolean {
  const src = SOUND_FILES[kind];
  if (!src || typeof Audio === 'undefined') return false;

  let base = audioCache.get(kind);
  if (!base) {
    base = new Audio(src);
    base.preload = 'auto';
    audioCache.set(kind, base);
  }

  // Clone when already playing so rapid consecutive moves never cut each other off.
  const player =
    base.paused || base.ended
      ? base
      : (base.cloneNode(true) as HTMLAudioElement);
  try {
    player.currentTime = 0;
  } catch {
    // Ignore seeking errors before metadata loads.
  }
  const playPromise = player.play();
  if (playPromise && typeof playPromise.catch === 'function') {
    void playPromise.catch(() => {});
  }
  return true;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as {webkitAudioContext?: typeof AudioContext})
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!audioContext) {
    audioContext = new AudioCtx();
  }
  if (audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => {});
  }
  return audioContext;
}

export function playChessSound(kind: MoveSoundKind, enabled: boolean): void {
  if (!enabled) return;
  if (playAudioFile(kind)) return;

  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);

  switch (kind) {
    case 'castle':
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(180, now);
      osc.frequency.exponentialRampToValueAtTime(96, now + 0.05);
      osc.frequency.setValueAtTime(215, now + 0.06);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.12);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.start(now);
      osc.stop(now + 0.14);
      break;
    case 'gameEnd':
      osc.type = 'sine';
      osc.frequency.setValueAtTime(330, now);
      osc.frequency.setValueAtTime(440, now + 0.09);
      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.start(now);
      osc.stop(now + 0.35);
      break;
    case 'illegal':
      osc.type = 'square';
      osc.frequency.setValueAtTime(120, now);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.075);
      break;
    default:
      break;
  }
}
