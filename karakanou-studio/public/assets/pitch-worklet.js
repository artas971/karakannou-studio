/* KarakAnnou Studio — Real-time dual-grain Hann-windowed pitch shifter AudioWorklet. */
class KarakanouPitchProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'semitones', defaultValue: 0, minValue: -6, maxValue: 6, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.bufferSize = 4096;
    this.grainSize = 2048;
    this.buffers = [new Float32Array(this.bufferSize), new Float32Array(this.bufferSize)];
    this.writeIndex = 0;
    this.phase = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !input.length || !output || !output.length) {
      return true;
    }

    const semitones = parameters.semitones[0] || 0;
    const numChannels = output.length;
    const frames = output[0].length;

    // Bit-exact pass-through when no transposition is requested.
    if (Math.abs(semitones) < 0.01) {
      for (let ch = 0; ch < numChannels; ch++) {
        const src = input[Math.min(ch, input.length - 1)];
        output[ch].set(src);
        const ring = this.buffers[ch] || (this.buffers[ch] = new Float32Array(this.bufferSize));
        for (let i = 0; i < frames; i++) {
          ring[(this.writeIndex + i) & (this.bufferSize - 1)] = src[i];
        }
      }
      this.writeIndex = (this.writeIndex + frames) & (this.bufferSize - 1);
      return true;
    }

    const ratio = Math.pow(2, semitones / 12);
    const phaseStep = (1 - ratio) / this.grainSize;
    const mask = this.bufferSize - 1;

    for (let i = 0; i < frames; i++) {
      this.phase += phaseStep;
      if (this.phase >= 1) this.phase -= 1;
      else if (this.phase < 0) this.phase += 1;

      const phaseB = (this.phase + 0.5) % 1;
      const delayA = this.phase * this.grainSize;
      const delayB = phaseB * this.grainSize;
      // Complementary raised-cosine crossfade window (wA + wB = 1).
      const weightA = 0.5 - 0.5 * Math.cos(2 * Math.PI * this.phase);
      const weightB = 1 - weightA;

      for (let ch = 0; ch < numChannels; ch++) {
        const src = input[Math.min(ch, input.length - 1)];
        const ring = this.buffers[ch] || (this.buffers[ch] = new Float32Array(this.bufferSize));
        ring[this.writeIndex] = src[i];

        const posA = this.writeIndex - delayA;
        const idxA0 = Math.floor(posA) & mask;
        const idxA1 = (idxA0 + 1) & mask;
        const fracA = posA - Math.floor(posA);
        const sampleA = ring[idxA0] + fracA * (ring[idxA1] - ring[idxA0]);

        const posB = this.writeIndex - delayB;
        const idxB0 = Math.floor(posB) & mask;
        const idxB1 = (idxB0 + 1) & mask;
        const fracB = posB - Math.floor(posB);
        const sampleB = ring[idxB0] + fracB * (ring[idxB1] - ring[idxB0]);

        output[ch][i] = sampleA * weightA + sampleB * weightB;
      }

      this.writeIndex = (this.writeIndex + 1) & mask;
    }

    return true;
  }
}

registerProcessor('karakanou-pitch', KarakanouPitchProcessor);
