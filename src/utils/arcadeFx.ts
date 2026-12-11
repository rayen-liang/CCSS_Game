const SOUND_MUTE_KEY = "ccss_game_sound_muted";

export function isSoundMuted(): boolean {
  try {
    return window.localStorage.getItem(SOUND_MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setSoundMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(SOUND_MUTE_KEY, muted ? "1" : "0");
  } catch {
    // Ignore storage quota / private mode issues.
  }
}

let sharedCtx: AudioContext | null = null;

function getAudioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx) {
    sharedCtx = new Ctor();
  }
  if (sharedCtx.state === "suspended") {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

export function playSfx(kind: "select" | "success" | "mineAlarm" | "urgentTick" | "boom"): void {
  if (isSoundMuted()) return;
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    const tone = (
      freq: number,
      startOffset: number,
      duration: number,
      type: OscillatorType,
      gainVal: number,
      endFreq?: number
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      if (endFreq) {
        osc.frequency.exponentialRampToValueAtTime(endFreq, now + startOffset + duration);
      }
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.linearRampToValueAtTime(gainVal, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (kind === "select") {
      tone(540, 0, 0.06, "triangle", 0.05, 720);
      return;
    }
    if (kind === "urgentTick") {
      tone(880, 0, 0.07, "square", 0.04, 740);
      return;
    }
    if (kind === "success") {
      tone(523.25, 0, 0.11, "triangle", 0.08);
      tone(659.25, 0.09, 0.11, "triangle", 0.08);
      tone(783.99, 0.18, 0.18, "triangle", 0.09);
      return;
    }
    if (kind === "mineAlarm") {
      // Two-stage klaxon siren sweep + low danger thud
      tone(920, 0, 0.17, "sawtooth", 0.09, 460);
      tone(920, 0.21, 0.17, "sawtooth", 0.09, 420);
      tone(960, 0.42, 0.22, "sawtooth", 0.09, 380);
      tone(110, 0, 0.24, "sine", 0.12, 55);
      return;
    }
    if (kind === "boom") {
      tone(140, 0, 0.35, "sawtooth", 0.12, 38);
    }
  } catch {
    // Audio playback can fail silently if user hasn't interacted yet.
  }
}
