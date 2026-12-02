/** Synthesized WebAudio SFX — muted until first user gesture. */

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  muted = true;
  private unlocked = false;

  async unlock(): Promise<void> {
    if (this.unlocked) return;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.22;
    this.master.connect(this.ctx.destination);
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.unlocked = true;
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.22;
    try {
      localStorage.setItem('orbivore_mute', m ? '1' : '0');
    } catch {
      /* ignore */
    }
  }

  loadMutePref(): void {
    try {
      const v = localStorage.getItem('orbivore_mute');
      if (v === '0') this.muted = false;
      if (v === '1') this.muted = true;
    } catch {
      /* ignore */
    }
  }

  private tone(
    freq: number,
    dur: number,
    type: OscillatorType,
    gain = 0.2,
    slideTo?: number,
  ): void {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo != null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private noiseBurst(dur: number, gain = 0.12): void {
    if (!this.ctx || !this.master || this.muted) return;
    const n = Math.floor(this.ctx.sampleRate * dur);
    const buffer = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const g = this.ctx.createGain();
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 900;
    g.gain.value = gain;
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start();
  }

  gulp(): void {
    this.tone(320, 0.08, 'sine', 0.16, 180);
    this.tone(520, 0.05, 'triangle', 0.08, 260);
  }

  eat(): void {
    this.tone(180, 0.12, 'sine', 0.2, 90);
    this.noiseBurst(0.08, 0.08);
  }

  split(): void {
    this.tone(240, 0.1, 'square', 0.08, 480);
    this.tone(120, 0.14, 'sine', 0.12, 60);
  }

  eject(): void {
    this.tone(420, 0.06, 'triangle', 0.1, 700);
  }

  merge(): void {
    this.tone(160, 0.16, 'sine', 0.14, 220);
  }

  death(): void {
    this.tone(200, 0.35, 'sawtooth', 0.1, 40);
    this.noiseBurst(0.25, 0.14);
  }

  ui(): void {
    this.tone(520, 0.05, 'sine', 0.08, 640);
  }

  /** Rising two-note pluck for a power-up firing. */
  power(): void {
    this.tone(380, 0.09, 'triangle', 0.12, 620);
    this.tone(620, 0.12, 'sine', 0.08, 900);
  }

  coin(): void {
    this.tone(880, 0.06, 'triangle', 0.08, 1180);
  }
}
