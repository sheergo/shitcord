/**
 * AudioWorklet processor for Opus capture.
 *
 * Accumulates 128-sample chunks (the typical AudioWorklet block size at 48kHz)
 * into 960-sample frames (20ms at 48kHz) and posts them to the main thread.
 * Runs off the main thread so audio capture never glitches under main-thread load.
 *
 * Output is silent — this processor exists to capture, not to pass through.
 */
class OpusCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(960);
    this._offset = 0;
    // Noise gate threshold: ~-50 dBFS. Typical room tone / fan hum sits
    // around -60 to -55 dBFS; quiet speech starts at -40 dBFS. This gates
    // background noise without clipping speech.
    this._gateThreshold = 0.005;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channel = input[0];
    let consumed = 0;

    while (consumed < channel.length) {
      const needed = 960 - this._offset;
      const toCopy = Math.min(channel.length - consumed, needed);
      this._buffer.set(channel.subarray(consumed, consumed + toCopy), this._offset);
      this._offset += toCopy;
      consumed += toCopy;

      if (this._offset >= 960) {
        // Noise gate: compute RMS, silence frame if below threshold.
        let sum = 0;
        for (let i = 0; i < 960; i++) {
          sum += this._buffer[i] * this._buffer[i];
        }
        const rms = Math.sqrt(sum / 960);
        const frame = rms < this._gateThreshold
          ? new Float32Array(960)  // silence — background noise gated
          : this._buffer.slice();  // real audio — copy and post
        this.port.postMessage(frame);
        this._offset = 0;
      }
    }

    // Output silence so the node can be connected to a silent GainNode
    // without passing audio through.
    const output = outputs[0];
    if (output && output[0]) {
      output[0].fill(0);
    }

    return true; // keep the processor alive
  }
}

registerProcessor('opus-capture-processor', OpusCaptureProcessor);
