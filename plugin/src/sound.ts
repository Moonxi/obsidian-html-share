/**
 * Pure Web Audio API real-time micro-sound synthesizer (SHARE-04).
 * Zero external audio files, zero network loads, ultra-soft peak gain (<= 0.06),
 * lazy AudioContext creation, silent error fallback, and clean disposal.
 */

type AudioContextConstructor = typeof AudioContext;

export class MicroSoundEngine {
  private readonly isEnabled: () => boolean;
  private ctx: AudioContext | null = null;
  private disposed = false;

  constructor(isEnabled: () => boolean) {
    this.isEnabled = isEnabled;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || !this.isEnabled()) {
      return null;
    }
    try {
      if (!this.ctx) {
        if (typeof window === "undefined") {
          return null;
        }
        const win = window as Window & {
          AudioContext?: AudioContextConstructor;
          webkitAudioContext?: AudioContextConstructor;
        };
        const Ctor = win.AudioContext ?? win.webkitAudioContext;
        if (!Ctor) {
          return null;
        }
        this.ctx = new Ctor();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private scheduleNote(params: {
    ctx: AudioContext;
    type: OscillatorType;
    startFreq: number;
    endFreq?: number;
    startTime: number;
    durationSec: number;
    peakGain: number;
  }): void {
    try {
      const { ctx, type, startFreq, endFreq, startTime, durationSec, peakGain } = params;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(startFreq, startTime);
      if (endFreq !== undefined && endFreq !== startFreq) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, endFreq),
          startTime + durationSec,
        );
      }

      const attackEnd = startTime + Math.min(0.005, durationSec * 0.25);
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(Math.min(0.06, peakGain), attackEnd);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore cleanup error
        }
      };

      osc.start(startTime);
      osc.stop(startTime + durationSec + 0.004);
    } catch {
      // Silent fallback on restricted audio hardware
    }
  }

  /**
   * Crisp, airy two-note chime (~70ms, peak gain 0.06).
   */
  public playCopy(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    try {
      const now = ctx.currentTime;
      this.scheduleNote({
        ctx,
        type: "sine",
        startFreq: 1046.5,
        startTime: now,
        durationSec: 0.036,
        peakGain: 0.052,
      });
      this.scheduleNote({
        ctx,
        type: "sine",
        startFreq: 1567.98,
        startTime: now + 0.026,
        durationSec: 0.044,
        peakGain: 0.06,
      });
    } catch {
      // Silent fallback
    }
  }

  /**
   * Soft rising three-note settling chord (~180ms, peak gain 0.06).
   */
  public playPublish(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    try {
      const now = ctx.currentTime;
      this.scheduleNote({
        ctx,
        type: "sine",
        startFreq: 523.25,
        startTime: now,
        durationSec: 0.085,
        peakGain: 0.048,
      });
      this.scheduleNote({
        ctx,
        type: "sine",
        startFreq: 659.25,
        startTime: now + 0.045,
        durationSec: 0.095,
        peakGain: 0.054,
      });
      this.scheduleNote({
        ctx,
        type: "sine",
        startFreq: 783.99,
        startTime: now + 0.09,
        durationSec: 0.09,
        peakGain: 0.06,
      });
    } catch {
      // Silent fallback
    }
  }

  /**
   * Ultra-short mechanical tick (~18ms, triangle wave pitch drop).
   */
  public playToggle(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    try {
      const now = ctx.currentTime;
      this.scheduleNote({
        ctx,
        type: "triangle",
        startFreq: 420,
        endFreq: 145,
        startTime: now,
        durationSec: 0.018,
        peakGain: 0.05,
      });
    } catch {
      // Silent fallback
    }
  }

  /**
   * Understated low descending tone (~100ms).
   */
  public playRevoke(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }
    try {
      const now = ctx.currentTime;
      this.scheduleNote({
        ctx,
        type: "triangle",
        startFreq: 310,
        endFreq: 165,
        startTime: now,
        durationSec: 0.1,
        peakGain: 0.055,
      });
    } catch {
      // Silent fallback
    }
  }

  public dispose(): void {
    this.disposed = true;
    const current = this.ctx;
    this.ctx = null;
    if (current) {
      try {
        void current.close().catch(() => {});
      } catch {
        // Ignore close error
      }
    }
  }
}
