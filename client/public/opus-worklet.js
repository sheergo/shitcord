/**
 * AudioWorklet processor for Opus capture.
 *
 * Accumulates 128-sample blocks into 960-sample frames (20ms at 48kHz),
 * applies an adaptive noise gate, and posts frames to the main thread.
 * Runs off the main thread so audio capture never glitches under load.
 *
 * Adaptive gate: tracks a running noise-floor estimate from frames that
 * fall below the current threshold. The gate threshold follows the noise
 * floor automatically — no manual calibration needed. Converges within
 * 2–3 seconds of quiet audio.
 */
class OpusCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(960);
    this._offset = 0;

    // Adaptive noise gate state.
    // Initial noise-floor estimate: conservative, adapts down quickly.
    this._noiseFloor = 0.001;
    // Gate threshold = noise floor × multiplier. 3× gives ~10 dB headroom
    // above the noise floor — quiet speech (~-40 dBFS) passes, room tone gates.
    this._gateRatio = 3.0;
    // Minimum threshold floor — prevents the gate from clamping to zero
    // in a perfectly silent room (which would gate even loud speech).
    this._minThreshold = 0.0005;
    // EMA smoothing factor for noise-floor updates. Lower = slower adaptation.
    // 0.05 → ~400 ms time constant (20 frames at 20 ms/frame).
    this._emaAlpha = 0.05;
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
        // Compute RMS of the 960-sample frame.
        let sum = 0;
        for (let i = 0; i < 960; i++) {
          sum += this._buffer[i] * this._buffer[i];
        }
        const rms = Math.sqrt(sum / 960);

        // Compute current gate threshold from noise-floor estimate.
        const threshold = Math.max(
          this._noiseFloor * this._gateRatio,
          this._minThreshold
        );

        // Adaptive noise-floor update:
        // If RMS < threshold, this frame is likely background noise —
        // update the noise-floor EMA so the gate tracks changing conditions.
        if (rms < threshold) {
          this._noiseFloor =
            this._noiseFloor * (1 - this._emaAlpha) + rms * this._emaAlpha;
        }

        const frame = rms < threshold
          ? new Float32Array(960)  // silence
          : this._buffer.slice();  // real audio

        this.port.postMessage(frame);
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
