// Runs on Chrome's audio thread (AudioWorklet). Collects the microphone's samples, already at
// 16 kHz (the AudioContext is created at that rate), into 80 ms blocks of 1280 samples, the size
// Deepgram Flux recommends, and hands each block to the page. Nothing is played or recorded.
// Each block carries the audio clock time it was finished at, so the page can tell how long it
// waited to be handled (a busy page queues blocks up; lag fix).

const BLOCK = 1280;

class JarvisPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    let i = 0;
    while (i < channel.length) {
      const n = Math.min(BLOCK - this.filled, channel.length - i);
      this.block.set(channel.subarray(i, i + n), this.filled);
      this.filled += n; i += n;
      if (this.filled === BLOCK) {
        // currentTime / sampleRate are AudioWorklet globals: the time at the start of this
        // 128-sample quantum, plus the samples of it used so far.
        this.port.postMessage({ samples: this.block, at: currentTime + i / sampleRate }, [this.block.buffer]);
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('jarvis-pcm', JarvisPcm);
