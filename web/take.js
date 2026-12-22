// Runs next to the microphone, in the browser's audio thread: hands on what it hears in pieces of about 40 ms.
class Take extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(2048);
    this.at = 0;
  }
  process([input]) {
    const heard = input[0];
    if (!heard) return true;
    for (let i = 0; i < heard.length; i++) {
      this.piece[this.at++] = heard[i];
      if (this.at < this.piece.length) continue;
      this.port.postMessage(this.piece, [this.piece.buffer]);
      this.piece = new Float32Array(2048);
      this.at = 0;
    }
    return true;
  }
}
registerProcessor('take', Take);
