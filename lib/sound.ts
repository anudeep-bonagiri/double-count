"use client";
// Dock sounds made in the tab with Web Audio: short noise bursts, no files.
// Silent until the wall switch marked "sound" is on.
let ctx: AudioContext | null = null;
let humGain: GainNode | null = null;
let on = false;

function noise(seconds: number): AudioBufferSourceNode {
  const buf = ctx!.createBuffer(1, Math.ceil(ctx!.sampleRate * seconds), ctx!.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx!.createBufferSource();
  src.buffer = buf;
  return src;
}

function burst(seconds: number, freq: number, q: number, level: number, type: BiquadFilterType = "bandpass") {
  if (!on || !ctx) return;
  const src = noise(seconds);
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(level, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + seconds);
  src.connect(filter).connect(gain).connect(ctx.destination);
  src.start();
}

export const sound = {
  set(next: boolean) {
    on = next;
    if (on && !ctx) ctx = new AudioContext();
    if (on) void ctx!.resume();
    if (!on) this.hum(false);
  },
  /** One counter wheel step. */
  clack() { burst(0.05, 1900, 5, 0.5); },
  /** Tape tearing on the cut. */
  tear() { burst(0.28, 3200, 0.8, 0.35, "highpass"); },
  /** The knife switch closing. */
  thunk() { burst(0.09, 320, 3, 0.7); },
  hum(run: boolean) {
    if (!ctx) return;
    if (!run || !on) {
      humGain?.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
      return;
    }
    if (!humGain) {
      const src = noise(2);
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 140;
      humGain = ctx.createGain();
      humGain.gain.value = 0;
      src.connect(filter).connect(humGain).connect(ctx.destination);
      src.start();
    }
    humGain.gain.setTargetAtTime(0.22, ctx.currentTime, 0.1);
  },
};
