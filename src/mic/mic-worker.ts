/**
 * Mic analysis Worker: receives mono blocks straight from the "gz-mic" AudioWorklet over a
 * MessagePort, runs MicAnalyzer (onset detection + chroma) and posts onsets, strum features and
 * ~30 Hz level updates to the main thread. Keeps all FFT work off both the audio render thread
 * and the 60 fps main thread.
 */
import { MicAnalyzer } from './analyzer';
import type { MainToWorkerMessage, MicBlockMessage, WorkerToMainMessage } from './messages';

const post = (m: WorkerToMainMessage) => (self as unknown as Worker).postMessage(m);

let analyzer: MicAnalyzer | null = null;
let port: MessagePort | null = null;
let sinceLevel = 0;

self.onmessage = (e: MessageEvent<MainToWorkerMessage>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      analyzer = new MicAnalyzer({ ...msg.options, sampleRate: msg.sampleRate });
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      return;
    }
    const levelEvery = Math.round(msg.sampleRate / 30);
    port = msg.port;
    port.onmessage = (ev: MessageEvent<MicBlockMessage>) => {
      const a = analyzer;
      const d = ev.data;
      if (!a || !d || !(d.samples instanceof Float32Array)) return;
      for (const out of a.process(d.samples, d.frame)) {
        if (out.type === 'onset') post({ type: 'onset', time: out.onset.time, strength: out.onset.strength });
        else post({ type: 'features', features: out.features });
      }
      sinceLevel += d.samples.length;
      if (sinceLevel >= levelEvery) {
        sinceLevel = 0;
        post({ type: 'level', rms: a.level(), noiseFloor: a.noiseFloor, learning: a.isLearning });
      }
    };
  } else if (msg.type === 'relearn') {
    analyzer?.relearnNoise();
  } else if (msg.type === 'stop') {
    if (port) port.onmessage = null;
    port?.close();
    analyzer = null;
    self.close();
  }
};
