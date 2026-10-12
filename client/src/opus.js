import { createDecoder, createEncoder, Application, Signal } from 'libopus-wasm';

let encoder = null;
let screenEncoder = null; // separate encoder so screen audio doesn't contaminate voice state
let screenDecoder = null; // separate decoder so screen audio doesn't contaminate voice state
let initPromise = null;

// ONE decoder per remote speaker. Opus decoders are stateful per-stream:
// feeding packets from two speakers through a single decoder corrupts its
// prediction state on every packet boundary and destroys the audio of both —
// the root cause of the 3+ participant crackle (every listener decodes
// N-1 interleaved streams through one shared decoder).
const userDecoders = new Map();         // nickname -> OpusDecoderHandle (ready)
const userDecoderPromises = new Map();  // nickname -> Promise (in-flight creation)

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
    vbr: true,
  });
}

/**
 * Lazily initialize the Opus encoder. Safe to call multiple times —
 * the WASM module loads once and subsequent calls return immediately.
 */
export async function initOpus() {
  if (encoder) return { encoder };
  if (initPromise) return initPromise;

  initPromise = (async () => {
    encoder = await _createEncoder();
    return { encoder };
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
 * Ensure a dedicated Opus decoder exists for one remote speaker.
 * Call on user-joined (async, before their audio arrives). Safe to call
 * repeatedly — concurrent calls share one creation promise.
 */
export function ensureUserDecoder(nickname) {
  // Always a promise. The cache-hit path used to return the decoder object
  // itself while the miss path returned a promise, and callers do
  // `ensureUserDecoder(n).catch(...)` — so a second call for an
  // already-cached speaker threw "…catch is not a function". Inside
  // applyRoster that exception killed the whole entered-room handler: the
  // joiner never flipped into the room (they were served by the server and
  // visible to everyone else, but their own UI stayed in the lobby).
  if (userDecoders.has(nickname)) return Promise.resolve(userDecoders.get(nickname));
  if (userDecoderPromises.has(nickname)) return userDecoderPromises.get(nickname);

  const p = createDecoder({ channels: 1, sampleRate: 48000 })
    .then((d) => {
      userDecoders.set(nickname, d);
      userDecoderPromises.delete(nickname);
      return d;
    })
    .catch((err) => {
      userDecoderPromises.delete(nickname);
      throw err;
    });
  userDecoderPromises.set(nickname, p);
  return p;
}

/**
 * Decode one Opus packet from a remote speaker with THEIR decoder.
 * Returns null if the decoder isn't ready yet (packets are dropped for the
 * brief instant before the lazy decoder finishes creating — inaudible).
 */
export function decodeUserOpus(nickname, packet) {
  const d = userDecoders.get(nickname);
  return d ? d.decodeFloat(packet) : null;
}

/**
 * Synthesize a concealment frame for a lost packet from one remote speaker,
 * using that speaker's decoder so PLC state stays per-stream.
 * @returns {Float32Array | null} 960 samples of concealed audio
 */
export function concealUserLoss(nickname) {
  const d = userDecoders.get(nickname);
  return d ? d.decodePacketLossFloat(960) : null;
}

/** Free one remote speaker's decoder (on user-left). */
export function freeUserDecoder(nickname) {
  const d = userDecoders.get(nickname);
  if (d) { d.free(); userDecoders.delete(nickname); }
  userDecoderPromises.delete(nickname);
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
 * Free WASM resources. Call on app shutdown.
 */
export function freeOpus() {
  if (encoder) { encoder.free(); encoder = null; }
  for (const nickname of [...userDecoders.keys()]) freeUserDecoder(nickname);
  if (screenEncoder) { screenEncoder.free(); screenEncoder = null; }
  if (screenDecoder) { screenDecoder.free(); screenDecoder = null; }
  initPromise = null;
}
