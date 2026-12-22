// PCM format constants and a minimal RIFF/WAVE writer. The recorder produces raw mono 16 kHz s16le;
// batch STT endpoints want a real container, and a 44-byte canonical header is all they need.

export const SAMPLE_RATE = 16000;
export const CHANNELS = 1;
export const BITS_PER_SAMPLE = 16;
/** Bytes of raw PCM per second of audio (32000 for mono 16 kHz s16le). */
export const BYTES_PER_SECOND = (SAMPLE_RATE * CHANNELS * BITS_PER_SAMPLE) / 8;

/** Canonical 44-byte WAV header for `dataBytes` bytes of integer PCM. */
export function wavHeader(dataBytes: number, sampleRate = SAMPLE_RATE, channels = CHANNELS, bitsPerSample = BITS_PER_SAMPLE): Buffer {
  const blockAlign = channels * (bitsPerSample / 8);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4); // file size minus the first 8 bytes
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16); // fmt chunk size for plain PCM
  h.writeUInt16LE(1, 20); // audio format 1 = integer PCM
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * blockAlign, 28); // byte rate
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bitsPerSample, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** Wrap raw PCM (one buffer or a list of chunks) in a WAV container. A trailing partial sample is dropped. */
export function pcmToWav(pcm: Buffer | readonly Buffer[], sampleRate = SAMPLE_RATE, channels = CHANNELS, bitsPerSample = BITS_PER_SAMPLE): Buffer {
  const parts = Buffer.isBuffer(pcm) ? [pcm] : [...pcm];
  const blockAlign = channels * (bitsPerSample / 8);
  let bytes = 0;
  for (const p of parts) bytes += p.length;
  bytes -= bytes % blockAlign;
  // Buffer.concat truncates to the given length, which also drops the partial sample.
  return Buffer.concat([wavHeader(bytes, sampleRate, channels, bitsPerSample), ...parts], 44 + bytes);
}
