import { Rnnoise } from '@shiguredo/rnnoise-wasm';

let denoiseState = null;
let initPromise = null;
// Set to true to re-enable RNNoise processing.
let _enabled = true;

/**
 * Lazily initialize RNNoise. Safe to call multiple times — the WASM module
 * loads once and subsequent calls return immediately.
 */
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

/**
 * Denoise a 960-sample Float32Array (20ms at 48kHz).
 * Currently bypassed to isolate audio crackling — set _enabled = true to re-enable.
 */
export function denoiseFrame(frame) {
  if (!_enabled || !denoiseState) return frame;

  // Split 960 samples into 2 × 480
  const subA = frame.subarray(0, 480);
  const subB = frame.subarray(480, 960);

  denoiseState.processFrame(subA);
  denoiseState.processFrame(subB);

  return frame;
}

export function freeRnnoise() {
  if (denoiseState) {
    denoiseState.destroy();
    denoiseState = null;
  }
  initPromise = null;
}
