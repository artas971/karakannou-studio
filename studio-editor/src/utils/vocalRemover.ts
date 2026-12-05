/**
 * Fast client-side DSP vocal reduction (Web Audio API) so users without Python/Demucs
 * can still split any stereo MP3/WAV/MP4 into an instrumental + vocal guide track in ~1-2s.
 * Preserves mono bass (< 150 Hz) so drums & bassline remain full and punchy.
 */

function encodeWavFromChannels(channels: Float32Array[], sampleRate: number): Blob {
  const numChannels = channels.length;
  const length = channels[0].length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function separateVocalsInBrowser(mediaBlob: Blob): Promise<{
  instrumentalBlob: Blob;
  vocalsBlob: Blob;
  durationSec: number;
  wasStereo: boolean;
}> {
  const arrayBuffer = await mediaBlob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const sr = decoded.sampleRate;
    const len = decoded.length;

    if (decoded.numberOfChannels < 2) {
      const mono = decoded.getChannelData(0);
      const copy = new Float32Array(mono);
      return {
        instrumentalBlob: encodeWavFromChannels([copy], sr),
        vocalsBlob: encodeWavFromChannels([new Float32Array(mono)], sr),
        durationSec: decoded.duration,
        wasStereo: false,
      };
    }

    const left = decoded.getChannelData(0);
    const right = decoded.getChannelData(1);

    const instL = new Float32Array(len);
    const instR = new Float32Array(len);
    const voc = new Float32Array(len);

    // 1-pole lowpass at ~150 Hz to preserve bass & kick drum in center channel
    const dt = 1 / sr;
    const rcLow = 1 / (2 * Math.PI * 150);
    const alphaLow = dt / (rcLow + dt);
    // 1-pole lowpass at ~3800 Hz for vocal presence isolation
    const rcHigh = 1 / (2 * Math.PI * 3800);
    const alphaHigh = dt / (rcHigh + dt);

    let lpMid = 0;
    let lpVocHi = 0;
    let maxInst = 0.001;
    let maxVoc = 0.001;

    for (let i = 0; i < len; i++) {
      const l = left[i];
      const r = right[i];
      const mid = (l + r) * 0.5;
      const side = (l - r) * 0.5;

      lpMid += alphaLow * (mid - lpMid);
      lpVocHi += alphaHigh * (mid - lpVocHi);

      // High-end air above 3.8 kHz kept gently in instrumental; center vocal band (150-3800Hz) cancelled
      const midAir = mid - lpVocHi;
      const vocalBand = lpVocHi - lpMid;

      const iL = lpMid + side * 1.15 + midAir * 0.45;
      const iR = lpMid - side * 1.15 + midAir * 0.45;

      instL[i] = iL;
      instR[i] = iR;
      voc[i] = vocalBand;

      const aI = Math.max(Math.abs(iL), Math.abs(iR));
      if (aI > maxInst) maxInst = aI;
      const aV = Math.abs(vocalBand);
      if (aV > maxVoc) maxVoc = aV;
    }

    const normInst = maxInst > 0.96 ? 0.96 / maxInst : 1;
    const normVoc = maxVoc > 0.96 ? 0.96 / maxVoc : 1;
    if (normInst < 1 || normVoc < 1) {
      for (let i = 0; i < len; i++) {
        instL[i] *= normInst;
        instR[i] *= normInst;
        voc[i] *= normVoc;
      }
    }

    return {
      instrumentalBlob: encodeWavFromChannels([instL, instR], sr),
      vocalsBlob: encodeWavFromChannels([voc], sr),
      durationSec: decoded.duration,
      wasStereo: true,
    };
  } finally {
    await ctx.close();
  }
}
