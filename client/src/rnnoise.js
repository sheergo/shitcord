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

  // Split 960 samples into 2 × 480 (RNNoise frame = 10ms at 48kHz).
  const subA = frame.subarray(0, 480);
  const subB = frame.subarray(480, 960);

  // processFrame denoises in-place AND returns VAD (0–1, higher = speech).
  const vadA = denoiseState.processFrame(subA);
  const vadB = denoiseState.processFrame(subB);

  // If both 10ms halves are clearly non-voice (keyboard click, desk bump,
  // background noise), silence the entire 20ms frame. This is far smarter
  // than amplitude gating — the neural net knows what speech looks like.
  if (vadA < 0.3 && vadB < 0.3) {
    frame.fill(0);
  }

  return frame;
}

export function freeRnnoise() {
  if (denoiseState) {
    denoiseState.destroy();
    denoiseState = null;
  }
  initPromise = null;
}
