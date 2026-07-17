import { Rnnoise } from '@shiguredo/rnnoise-wasm';

let denoiseState = null;
let initPromise = null;
let _enabled = true;

// Post-RNNoise adaptive gate state.
// RNNoise reduces noise but doesn't fully silence it. This gate runs AFTER
// RNNoise — since the neural net already pushed the noise floor down, we
// can cleanly separate remaining low-level hum from real speech.
let _noiseFloor = 0.0005;
let _gated = false;
const GATE_CLOSE = 2.5;  // close below noiseFloor × 2.5
const GATE_OPEN = 5.0;   // open above noiseFloor × 5.0
const MIN_THRESHOLD = 0.0003;
const EMA_ALPHA = 0.03;

export async function initRnnoise() {
  if (denoiseState) return denoiseState;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const rnnoise = await Rnnoise.load();
    denoiseState = rnnoise.createDenoiseState();
    return denoiseState;
  })();

  return initPromise;
}

export function denoiseFrame(frame) {
  if (!_enabled || !denoiseState) return frame;

  // Split 960 samples into 2 × 480 (RNNoise frame = 10ms at 48kHz).
  denoiseState.processFrame(frame.subarray(0, 480));
  denoiseState.processFrame(frame.subarray(480, 960));

  // Post-RNNoise adaptive gate.
  // Compute RMS of denoised audio.
  let sum = 0;
  for (let i = 0; i < 960; i++) sum += frame[i] * frame[i];
  const rms = Math.sqrt(sum / 960);

  const closeThresh = Math.max(_noiseFloor * GATE_CLOSE, MIN_THRESHOLD);
  const openThresh = Math.max(_noiseFloor * GATE_OPEN, MIN_THRESHOLD * 2);

  if (_gated) {
    if (rms > openThresh) _gated = false;
  } else {
    if (rms < closeThresh) {
      _gated = true;
      // Update noise floor from noise-only frames.
      _noiseFloor = _noiseFloor * (1 - EMA_ALPHA) + rms * EMA_ALPHA;
    }
  }

  if (_gated) frame.fill(0);

  return frame;
}

export function freeRnnoise() {
  if (denoiseState) {
    denoiseState.destroy();
    denoiseState = null;
  }
  initPromise = null;
}
