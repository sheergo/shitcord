// client/src/h264.js — WebCodecs H.264 encoder + decoder for screen sharing

export const SCREEN_CODEC = 'avc1.4d0028'; // H.264 Constrained Baseline, Level 4.0
const WIDTH = 1280;
const HEIGHT = 720;
const BITRATE = 1_000_000; // 1 Mbps
const FRAMERATE = 30;
const KEYFRAME_INTERVAL = 90; // keyframe every 3 seconds at 30fps

export function isH264Supported() {
  return typeof VideoEncoder !== 'undefined'
    && typeof VideoDecoder !== 'undefined'
    && typeof MediaStreamTrackProcessor !== 'undefined';
}

/**
 * Start encoding a MediaStreamTrack as H.264.
 * @param {MediaStreamTrack} track
 * @param {(chunk: EncodedVideoChunk, desc: ArrayBuffer|null) => void} onChunk
 *   Called for each encoded frame. `desc` is the decoder config description
 *   (AVC record) on the first output; null for subsequent frames.
 * @returns {{ stop: () => Promise<void> }}
 */
export function createH264Encoder(track, onChunk) {
  let frameCount = 0;
  let stopped = false;

  const processor = new MediaStreamTrackProcessor({ track });
  const reader = processor.readable.getReader();

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (stopped) return;
      const desc = metadata?.decoderConfig?.description || null;
      onChunk(chunk, desc);
    },
    error: (e) => {
      console.error('H.264 encoder error:', e);
    },
  });

  encoder.configure({
    codec: SCREEN_CODEC,
    width: WIDTH,
    height: HEIGHT,
    bitrate: BITRATE,
    framerate: FRAMERATE,
    bitrateMode: 'constant',
  });

  async function pump() {
    try {
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        const isKey = frameCount % KEYFRAME_INTERVAL === 0;
        encoder.encode(value, { keyFrame: isKey });
        if (encoder.encodeQueueSize > 10) {
          await new Promise(r => setTimeout(r, 5));
        }
        value.close();
        frameCount++;
      }
    } catch (e) {
      if (!stopped) console.error('H.264 encoder pump error:', e);
    }
  }

  pump();

  return {
    async stop() {
      stopped = true;
      try { reader.cancel(); } catch { /* ignore */ }
      try { await encoder.flush(); } catch { /* ignore */ }
      try { encoder.close(); } catch { /* ignore */ }
    },
  };
}

/**
 * Create an H.264 decoder.
 * @param {(frame: VideoFrame) => void} onFrame
 * @param {ArrayBuffer} [description] — AVC decoder config record from the encoder
 * @returns {{ decode: (chunk: EncodedVideoChunk) => void, close: () => void }}
 */
export function createH264Decoder(onFrame, description) {
  let configured = false;
  let firstChunk = true;

  const decoder = new VideoDecoder({
    output: (frame) => {
      console.log('[H264 decoder] OUTPUT frame', frame.displayWidth, 'x', frame.displayHeight, 'timestamp', frame.timestamp);
      onFrame(frame);
    },
    error: (e) => {
      console.error('[H264 decoder] ERROR:', e.message, e);
    },
  });

  return {
    decode(chunk) {
      if (!configured) {
        decoder.configure({
          codec: SCREEN_CODEC,
          ...(description ? { description } : {}),
        });
        configured = true;
        firstChunk = true;
      }
      try {
        // First chunk after configure MUST be a key frame.
        // NAL type detection is unreliable (AVCC vs Annex B format).
        // Force key for the first chunk to guarantee decoder init.
        if (firstChunk && chunk.type !== 'key') {
          const forced = new EncodedVideoChunk({
            type: 'key',
            data: new Uint8Array(chunk.data),
            timestamp: chunk.timestamp,
            duration: chunk.duration,
          });
          decoder.decode(forced);
        } else {
          decoder.decode(chunk);
        }
        firstChunk = false;
      } catch (e) {
        console.error('H.264 decode error:', e);
        firstChunk = true; // reset — next frame after error must also be key
      }
    },
    close() {
      try { decoder.close(); } catch { /* ignore */ }
    },
  };
}
