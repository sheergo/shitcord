// client/src/h264.js — WebCodecs H.264 encoder + decoder for screen sharing

export const SCREEN_CODEC = 'avc1.4d0028'; // H.264 Constrained Baseline, Level 4.0
const WIDTH = 1280;
const HEIGHT = 720;
const BITRATE = 1_000_000; // 1 Mbps
const FRAMERATE = 30;
const KEYFRAME_INTERVAL = 90; // keyframe every 3 seconds at 30fps

/** Check if WebCodecs API is available in this browser. */
export function isH264Supported() {
  return typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined';
}

/**
 * Start encoding a MediaStreamTrack as H.264.
 * Calls onChunk(EncodedVideoChunk) for each encoded frame.
 * Returns { stop } to stop encoding.
 */
export function createH264Encoder(track, onChunk) {
  let frameCount = 0;
  let stopped = false;

  const processor = new MediaStreamTrackProcessor({ track });
  const reader = processor.readable.getReader();

  const encoder = new VideoEncoder({
    output: (chunk) => {
      if (stopped) return;
      onChunk(chunk);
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

  // Read raw VideoFrame from track and pump into encoder
  async function pump() {
    try {
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done || stopped) break;

        const isKey = frameCount % KEYFRAME_INTERVAL === 0;
        encoder.encode(value, { keyFrame: isKey });
        // Backpressure: if encoder queue is backing up, yield to let it drain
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
 * Calls onFrame(VideoFrame) for each decoded frame.
 * Returns { decode, close }.
 */
export function createH264Decoder(onFrame) {
  let configured = false;

  const decoder = new VideoDecoder({
    output: (frame) => {
      onFrame(frame);
    },
    error: (e) => {
      console.error('H.264 decoder error:', e);
    },
  });

  return {
    decode(chunk) {
      if (!configured) {
        decoder.configure({ codec: SCREEN_CODEC });
        configured = true;
      }
      try {
        decoder.decode(chunk);
      } catch (e) {
        console.error('H.264 decode error:', e);
      }
    },
    close() {
      try { decoder.close(); } catch { /* ignore */ }
    },
  };
}
