import { createDecoder, createEncoder, Application, Signal } from 'libopus-wasm';

let encoder = null;
let decoder = null;
let screenEncoder = null; // separate encoder so screen audio doesn't contaminate voice state
let screenDecoder = null; // separate decoder so screen audio doesn't contaminate voice state
let initPromise = null;

function _createEncoder() {
  return createEncoder({
    channels: 1,
    sampleRate: 48000,
    application: Application.Voip,
    bitrate: 64000,
    complexity: 10,
    dtx: false,
    fec: true,
    packetLossPercent: 10,
    signal: Signal.Voice,
    vbr: false,
  });
}

/**
 * Lazily initialize Opus encoder/decoder. Safe to call multiple times —
 * the WASM module loads once and subsequent calls return immediately.
 */
export async function initOpus() {
  if (encoder && decoder) return { encoder, decoder };
  if (initPromise) return initPromise;

  initPromise = (async () => {
    encoder = await _createEncoder();
    decoder = await createDecoder({ channels: 1, sampleRate: 48000 });
    return { encoder, decoder };
  })();

  return initPromise;
}

/**
 * Initialize a SEPARATE Opus encoder for screen audio.
 * Sharing the voice encoder with screen audio corrupts the codec's internal
 * prediction state — voice and system audio have completely different
 * characteristics, and alternating frames through one encoder destroys
 * compression quality for both.
 */
export async function initScreenOpus() {
  if (screenEncoder) return screenEncoder;
  screenEncoder = await _createEncoder();
  return screenEncoder;
}

/** Encode screen audio with the dedicated screen encoder. */
export function encodeScreenOpus(pcm) {
  return screenEncoder.encodeFloat(pcm);
}

/** Free screen audio encoder resources. */
export function freeScreenOpus() {
  if (screenEncoder) { screenEncoder.free(); screenEncoder = null; }
}

/** Initialize a separate Opus decoder for screen audio. */
export async function initScreenOpusDecoder() {
  if (screenDecoder) return screenDecoder;
  screenDecoder = await createDecoder({ channels: 1, sampleRate: 48000 });
  return screenDecoder;
}

/** Decode screen audio with the dedicated screen decoder. */
export function decodeScreenOpus(packet) {
  return screenDecoder.decodeFloat(packet);
}

/** Free screen audio decoder resources. */
export function freeScreenOpusDecoder() {
  if (screenDecoder) { screenDecoder.free(); screenDecoder = null; }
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
  if (screenEncoder) { screenEncoder.free(); screenEncoder = null; }
  if (screenDecoder) { screenDecoder.free(); screenDecoder = null; }
  initPromise = null;
}
