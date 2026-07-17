/**
 * AudioWorklet processor for Opus capture.
 *
 * Accumulates 128-sample blocks into 960-sample frames (20ms at 48kHz)
 * and posts them to the main thread for RNNoise processing + Opus encoding.
 * Runs off the main thread so capture never glitches under load.
 *
 * No noise gate here — RNNoise on the main thread handles suppression.
 * A gate in the worklet causes crackling when speech hovers near threshold.
 */
class OpusCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(960);
    this._offset = 0;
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
        this.port.postMessage(this._buffer.slice());
        this._offset = 0;
      }
    }

    // Output silence — this processor captures, doesn't pass through.
    const output = outputs[0];
    if (output && output[0]) {
      output[0].fill(0);
    }

    return true;
  }
}

registerProcessor('opus-capture-processor', OpusCaptureProcessor);
