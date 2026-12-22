// Media keeps playing while canvas work blocks requestAnimationFrame. Use the
// entire elapsed interval, excluding paused time and explicit playhead jumps.
export class PreviewTransport {
  private previous?: { now: number; position: number; rate: number };

  reset() { this.previous = undefined; }

  advance(now: number, position: number, rate: number, end: number, loop?: [number, number]) {
    const last = this.previous;
    let jump = !!last && Math.abs(last.position - position) > 0.01;
    const elapsed = !last || jump ? 0 : Math.max(0, now - last.now);
    let time = position + elapsed * (last?.rate ?? rate);
    let stop = false;
    if (loop && loop[1] > loop[0]) {
      const [start, finish] = loop;
      const span = finish - start;
      if (rate > 0 && time >= finish) {
        time = start + (time - finish) % span;
        jump = true;
      } else if (rate < 0 && time <= start) {
        time = finish - (start - time) % span;
        jump = true;
      }
    } else if (rate > 0 && time >= end) {
      time = end;
      stop = true;
    } else if (rate < 0 && time <= 0) {
      time = 0;
      stop = true;
    }
    this.previous = stop ? undefined : { now, position: time, rate };
    return { time, stop, jump };
  }
}

// A decoder can take several frames to start after seeking. Re-seeking on
// every frame prevents it ever reaching playing state, especially on long MP3s.
export class AudioFollower {
  private started = false;
  private seekAt = -Infinity;
  private driftSince?: number;
  private pendingJump = false;

  drive(el: HTMLAudioElement, target: number, rate: number, now: number, jump: boolean) {
    this.pendingJump ||= jump;
    const drift = (target - el.currentTime) / rate;
    const error = Math.abs(drift);
    const first = !this.started || this.pendingJump || el.ended;
    let speed = rate;
    if (el.readyState >= 1 && !el.seeking) {
      if (first || error < 0.045) this.driftSince = undefined;
      else this.driftSince ??= now;
      const sustained = this.driftSince !== undefined && now - this.driftSince > 200;
      const correct = sustained && error > 0.18 && now - this.seekAt >= 1200;
      if ((first && error > 0.015) || correct) {
        try {
          el.currentTime = target;
        } catch {
          // A source can become unavailable while its decoder is being replaced.
          // Leave the correction pending without aborting the entire preview loop.
          this.pendingJump = true;
          return;
        }
        this.seekAt = now;
        this.driftSince = undefined;
      } else if (sustained && error <= 0.18 && !el.paused) {
        speed *= 1 + Math.sign(drift) * 0.02;
      }
      this.started = true;
      this.pendingJump = false;
    }
    speed = Math.max(0.25, Math.min(8, speed));
    if (Math.abs(el.playbackRate - speed) > 0.001) el.playbackRate = speed;
    if (el.paused && !el.ended && el.readyState >= 2 && !el.seeking &&
        (!Number.isFinite(el.duration) || target < el.duration - 0.005)) {
      el.play().catch(() => {});
    }
  }
}
