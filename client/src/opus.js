import { createDecoder, createEncoder, Application, Signal } from 'libopus-wasm';

let encoder = null;
let decoder = null;
let initPromise = null;

/**
 * Lazily initialize Opus encoder/decoder. Safe to call multiple times —
 * the WASM module loads once and subsequent calls return immediately.
 */
export async function initOpus() {
  if (encoder && decoder) return { encoder, decoder };
  if (initPromise) return initPromise;

  initPromise = (async () => {
    // Explicit 48kHz to match AudioContext sample rate.
    // Mono VOIP, CBR 32kbps — predictable quality, no DTX/VBR artifacts.
    // FEC + PLC for loss resilience, max complexity for best compression.
    encoder = await createEncoder({
      channels: 1,
      sampleRate: 48000,
      application: Application.Voip,
      bitrate: 32000,
      complexity: 10,
      dtx: false,
      fec: true,
      packetLossPercent: 10,
      signal: Signal.Voice,
      vbr: false,
    });
    decoder = await createDecoder({ channels: 1, sampleRate: 48000 });
    return { encoder, decoder };
  })();

  return initPromise;
}

/**
 * Encode a 960-sample Float32 PCM frame into an Opus packet.
 * @param {Float32Array} pcm - 960 samples, mono, [-1, 1]
 * @returns {Uint8Array} Opus-encoded packet (~40-80 bytes)
 */
export function encodeOpus(pcm) {
  return encoder.encodeFloat(pcm);
}

/**
 * Decode an Opus packet into a 960-sample Float32 PCM frame.
 * @param {Uint8Array} packet - Opus-encoded bytes
 * @returns {Float32Array} 960 samples, mono, [-1, 1]
 */
export function decodeOpus(packet) {
  return decoder.decodeFloat(packet);
}

/**
 * Synthesize a concealment frame when a packet is lost.
 * Fills the gap with PLC-generated audio instead of silence.
 * @returns {Float32Array} 960 samples of concealed audio
 */
export function concealLoss() {
  return decoder.decodePacketLossFloat(960);
}

/**
 * Free WASM resources. Call on app shutdown.
 */
export function freeOpus() {
  if (encoder) { encoder.free(); encoder = null; }
  if (decoder) { decoder.free(); decoder = null; }
  initPromise = null;
}
