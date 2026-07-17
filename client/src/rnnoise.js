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

  // RNNoise expects 16-bit PCM (values ~±32768), but we have Float32 [-1, 1].
  // Scale up before processing, scale back after.
  const scale = 32768;
  for (let i = 0; i < 960; i++) frame[i] *= scale;

  // Split into 2 × 480 (RNNoise works on 10ms frames at 48kHz).
  denoiseState.processFrame(frame.subarray(0, 480));
  denoiseState.processFrame(frame.subarray(480, 960));

  // Scale back to Float32 [-1, 1].
  for (let i = 0; i < 960; i++) frame[i] /= scale;

  return frame;
}

export function freeRnnoise() {
  if (denoiseState) {
    denoiseState.destroy();
    denoiseState = null;
  }
  initPromise = null;
}
