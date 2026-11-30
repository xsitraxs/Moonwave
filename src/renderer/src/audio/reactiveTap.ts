/** The visualizer listens to copies of the playing decks. Unlike createMediaElementSource, captureStream
 * does not redirect the element's output. A failed capture must cost only the animation, never the sound.
 */
type CapturableAudio = HTMLAudioElement & { captureStream?: () => MediaStream };
type DeckSample = { audio: CapturableAudio; level: number };
type Tap = {
  stream: MediaStream;
  input?: { source: MediaStreamAudioSourceNode; gain: GainNode; track: MediaStreamTrack };
};

export class ReactiveTap {
  private taps = new Map<HTMLAudioElement, Tap>();
  private failed = new WeakSet<HTMLAudioElement>();
  private context: AudioContext | null = null;
  private node: AnalyserNode | null = null;

  read(decks: readonly DeckSample[]): AnalyserNode | null {
    if (this.context?.state === "closed") this.stop();
    // Keep the same analyser while adding/removing decks, so crossfades don't reset its history.
    let connected = false;
    for (const { audio, level } of decks) {
      let tap = this.taps.get(audio);
      if (this.failed.has(audio) || !audio.captureStream || (!tap && (audio.paused || audio.readyState < 2))) continue;
      try {
        if (!tap) {
          tap = { stream: audio.captureStream() };
          this.taps.set(audio, tap);
        }
        // Capture may expose the audio track a little later than the element starts playing.
        const track = tap.stream.getAudioTracks().find((track) => track.readyState === "live");
        if (tap.input && tap.input.track !== track) this.disconnect(tap);
        if (!track) continue;
        if (!tap.input) {
          const { context, node } = this.analyser();
          const gain = context.createGain();
          gain.gain.value = audio.paused ? 0 : level;
          const source = context.createMediaStreamSource(tap.stream);
          tap.input = { source, gain, track };
          source.connect(gain).connect(node);
        } else tap.input.gain.gain.value = audio.paused ? 0 : level;
        connected ||= !audio.paused;
      } catch {
        this.release(audio);
        // Retry only on a new source or after re-enabling effects; don't disturb the other deck.
        this.failed.add(audio);
      }
    }
    for (const audio of this.taps.keys()) {
      if (!decks.some((deck) => deck.audio === audio)) this.release(audio);
    }
    if (!this.taps.size) this.close();
    return connected && this.context?.state === "running" ? this.node : null;
  }

  private analyser() {
    if (!this.context || !this.node) {
      // Chromium's silent sink avoids opening a second output device. No node connects to the destination.
      const options: AudioContextOptions & { sinkId: { type: "none" } } = { sinkId: { type: "none" } };
      const context = (this.context = new AudioContext(options));
      const node = (this.node = context.createAnalyser());
      node.fftSize = 1024;
      node.smoothingTimeConstant = 0.3;
      if (context.state === "suspended") void context.resume().catch(() => undefined);
    }
    return { context: this.context, node: this.node };
  }

  private disconnect(tap: Tap) {
    tap.input?.source.disconnect();
    tap.input?.gain.disconnect();
    tap.input = undefined;
  }

  private release(audio: HTMLAudioElement) {
    const tap = this.taps.get(audio);
    if (!tap) return;
    this.disconnect(tap);
    tap.stream.getTracks().forEach((track) => track.stop());
    this.taps.delete(audio);
  }

  private close() {
    if (this.context && this.context.state !== "closed") void this.context.close().catch(() => undefined);
    this.context = this.node = null;
  }

  stop(audio?: HTMLAudioElement) {
    if (audio) {
      this.release(audio);
      this.failed.delete(audio);
    } else {
      for (const audio of this.taps.keys()) this.release(audio);
      this.failed = new WeakSet();
    }
    if (!this.taps.size) this.close();
  }
}
