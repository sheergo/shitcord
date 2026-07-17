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
    console.log('[RNNoise] Loading WASM module...');
    const rnnoise = await Rnnoise.load();
    console.log('[RNNoise] Loaded. Creating denoise state...');
    denoiseState = rnnoise.createDenoiseState();
    console.log('[RNNoise] Ready. Frame size:', rnnoise.frameSize);
    return denoiseState;
  })();

  return initPromise;
}

/**
 * Denoise a 960-sample Float32Array (20ms at 48kHz).
 * Currently bypassed to isolate audio crackling — set _enabled = true to re-enable.
 */
let _callCount = 0;
export function denoiseFrame(frame) {
  _callCount++;
  // Log once every 50 frames (~1 second)
  if (_callCount % 50 === 0) {
    console.log('[RNNoise] denoiseFrame called', _callCount, 'times, enabled:', _enabled, 'ready:', !!denoiseState);
  }

  if (!_enabled || !denoiseState) {
    if (_callCount === 1) console.warn('[RNNoise] NOT processing — enabled:', _enabled, 'state:', !!denoiseState);
    return frame;
  }

  // Split 960 samples into 2 × 480 (RNNoise frame = 10ms at 48kHz).
  const subA = frame.subarray(0, 480);
  const subB = frame.subarray(480, 960);

  // processFrame denoises in-place.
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
