/**
 * AudioWorklet processor for Opus capture.
 *
 * Accumulates 128-sample blocks into 960-sample frames (20ms at 48kHz),
 * applies an adaptive noise gate with hysteresis, and posts frames to
 * the main thread. Runs off the main thread.
 *
 * Hysteresis: closes at noiseFloor×2.5, opens at noiseFloor×4.0.
 * This dead zone prevents rapid toggling (crackling) when speech
 * hovers near the threshold.
 */
class OpusCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(960);
    this._offset = 0;

    // Adaptive noise gate with hysteresis.
    this._noiseFloor = 0.001;
    this._closeRatio = 2.0;  // gate closes (silence) below noiseFloor × 2.0
    this._openRatio = 5.0;   // gate opens (audio) above noiseFloor × 5.0
    this._minThreshold = 0.0005;
    this._emaAlpha = 0.08;   // faster adaptation (~250ms time constant)
    this._gated = false;     // current gate state: true = silencing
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
        // Compute RMS.
        let sum = 0;
        for (let i = 0; i < 960; i++) {
          sum += this._buffer[i] * this._buffer[i];
        }
        const rms = Math.sqrt(sum / 960);

        // Hysteresis thresholds.
        const closeThresh = Math.max(this._noiseFloor * this._closeRatio, this._minThreshold);
        const openThresh = Math.max(this._noiseFloor * this._openRatio, this._minThreshold * 2);

        if (this._gated) {
          // Currently muted — only open if well above noise floor.
          if (rms > openThresh) this._gated = false;
        } else {
          // Currently open — only close if clearly just noise.
          if (rms < closeThresh) {
            this._gated = true;
            // Update noise-floor estimate from this noise-only frame.
            this._noiseFloor =
              this._noiseFloor * (1 - this._emaAlpha) + rms * this._emaAlpha;
          }
        }

        const frame = this._gated
          ? new Float32Array(960)
          : this._buffer.slice();

        this.port.postMessage(frame);
        this._offset = 0;
      }
    }

    const output = outputs[0];
    if (output && output[0]) {
      output[0].fill(0);
    }

    return true;
  }
}

registerProcessor('opus-capture-processor', OpusCaptureProcessor);
