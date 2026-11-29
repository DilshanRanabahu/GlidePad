import { initialState, step, tick, type Output, type Point, type RecognizerSettings, type State } from '../gestures/recognizer';
import { DOUBLE_TAP_MS, GAIN_SLOW_PX_PER_MM, MM_PER_DP } from '../gestures/constants';

const S: RecognizerSettings = {
  sensitivity: 1,
  acceleration: 0, // linear, so expected pixels are easy to compute
  scrollSpeed: 1,
  naturalScroll: true,
  fastTap: false,
};

/** Replays touch events and collects outputs. */
class Pad {
  st: State = { ...initialState };
  out: Output[] = [];
  constructor(private s: RecognizerSettings = S) {}
  private ev(kind: 'down' | 'move' | 'up' | 'cancel', touches: Point[], now: number) {
    const r = step(this.st, { kind, touches, now }, this.s);
    this.st = r.state;
    this.out.push(...r.out);
    return this;
  }
  down(now: number, ...t: Point[]) { return this.ev('down', t, now); }
  move(now: number, ...t: Point[]) { return this.ev('move', t, now); }
  up(now: number, ...t: Point[]) { return this.ev('up', t, now); }
  cancel(now: number) { return this.ev('cancel', [], now); }
  tick(now: number) {
    const r = tick(this.st, now);
    this.st = r.state;
    this.out.push(...r.out);
    return this;
  }
  kinds() { return this.out.map((o) => (o.k === 'click' ? `click:${o.b}` : o.k === 'button' ? `button:${o.down}` : o.k)); }
}

const p = (x: number, y: number): Point => ({ x, y });

describe('single finger', () => {
  test('tap → left click after the double-tap window', () => {
    const pad = new Pad().down(0, p(100, 100)).up(100);
    expect(pad.out).toEqual([]);
    pad.tick(100 + DOUBLE_TAP_MS);
    expect(pad.kinds()).toEqual(['click:l']);
    expect(pad.st.mode).toBe('idle');
  });

  test('fast tap clicks immediately', () => {
    const pad = new Pad({ ...S, fastTap: true }).down(0, p(100, 100)).up(100);
    expect(pad.kinds()).toEqual(['click:l']);
  });

  test('long press is not a tap', () => {
    const pad = new Pad().down(0, p(100, 100)).up(500).tick(2000);
    expect(pad.out).toEqual([]);
  });

  test('small jitter is still a tap', () => {
    const pad = new Pad().down(0, p(100, 100)).move(30, p(104, 103)).up(90).tick(1000);
    expect(pad.kinds()).toEqual(['click:l']);
  });

  test('moving sends deltas and is not a tap', () => {
    const pad = new Pad()
      .down(0, p(100, 100))
      .move(16, p(120, 100)) // passes slop: sends the whole 20 dp
      .move(32, p(130, 95))
      .up(48)
      .tick(1000);
    // acceleration 0 → constant gain of GAIN_SLOW px/mm
    const K = GAIN_SLOW_PX_PER_MM * MM_PER_DP;
    expect(pad.out).toHaveLength(2);
    expect(pad.out[0]).toMatchObject({ k: 'move', dy: 0 });
    expect((pad.out[0] as { dx: number }).dx).toBeCloseTo(20 * K);
    expect((pad.out[1] as { dx: number }).dx).toBeCloseTo(10 * K);
    expect((pad.out[1] as { dy: number }).dy).toBeCloseTo(-5 * K);
  });
});

describe('tap and drag', () => {
  test('tap, touch again and move → drag', () => {
    const pad = new Pad()
      .down(0, p(100, 100))
      .up(80)
      .down(200, p(100, 100))
      .move(220, p(130, 100))
      .move(240, p(140, 100))
      .up(300);
    expect(pad.kinds()).toEqual(['button:true', 'move', 'move', 'button:false']);
  });

  test('two quick taps → double click, no extra single click', () => {
    const pad = new Pad().down(0, p(100, 100)).up(80).down(200, p(100, 100)).up(260).tick(2000);
    expect(pad.kinds()).toEqual(['dclick']);
  });

  test('second touch after the window → click, then a new gesture', () => {
    const pad = new Pad().down(0, p(100, 100)).up(80).down(80 + DOUBLE_TAP_MS + 50, p(100, 100));
    expect(pad.kinds()).toEqual(['click:l']);
    expect(pad.st.mode).toBe('one');
  });

  test('cancel while dragging releases the button', () => {
    const pad = new Pad().down(0, p(100, 100)).up(80).down(200, p(100, 100)).move(220, p(140, 100)).cancel(230);
    expect(pad.kinds()).toEqual(['button:true', 'move', 'button:false']);
  });
});

describe('touchpad-like acceleration', () => {
  const travel = (s: RecognizerSettings, stepDp: number, stepMs: number) => {
    const pad = new Pad(s).down(0, p(0, 500));
    let x = 0;
    for (let t = stepMs; t <= stepMs * 20; t += stepMs) {
      x += stepDp;
      pad.move(t, p(x, 500));
    }
    return pad.out.reduce((sum, o) => sum + (o.k === 'move' ? o.dx : 0), 0);
  };
  const accel = { ...S, acceleration: 1 };

  test('the same finger distance moves the cursor further when fast', () => {
    const slow = travel(accel, 2, 16); // 40 dp over 320 ms ≈ 20 mm/s
    const fast = travel(accel, 2, 1); // same 40 dp over 20 ms → fast swipe
    expect(fast).toBeGreaterThan(slow * 3);
  });

  test('a normal swipe crosses a good part of the screen', () => {
    // ~40 mm of finger travel at ~200 mm/s: a typical laptop swipe.
    const px = travel(accel, 12.6, 10); // 12.6 dp = 2 mm per 10 ms
    expect(px).toBeGreaterThan(1000);
  });
});

describe('multi finger', () => {
  test('two-finger tap → right click', () => {
    const pad = new Pad().down(0, p(100, 100)).down(10, p(100, 100), p(160, 100)).up(120, p(100, 100)).up(130);
    expect(pad.kinds()).toEqual(['click:r']);
  });

  test('three-finger tap → middle click', () => {
    const pad = new Pad()
      .down(0, p(100, 100))
      .down(5, p(100, 100), p(150, 100))
      .down(10, p(100, 100), p(150, 100), p(200, 100))
      .up(150);
    expect(pad.kinds()).toEqual(['click:m']);
  });

  test('two-finger drag → scroll, natural direction', () => {
    const pad = new Pad()
      .down(0, p(100, 100), p(160, 100))
      .move(16, p(100, 130), p(160, 130)) // fingers down 30 dp
      .up(40);
    // natural scrolling: fingers down → scroll up (+), 30 dp = 1 notch
    expect(pad.out).toEqual([{ k: 'scroll', dx: 0, dy: 1 }]);
  });

  test('traditional scrolling inverts', () => {
    const pad = new Pad({ ...S, naturalScroll: false })
      .down(0, p(100, 100), p(160, 100))
      .move(16, p(100, 130), p(160, 130));
    expect(pad.out[0]).toMatchObject({ k: 'scroll', dy: -1 });
  });

  test('scrolling is never a right click', () => {
    const pad = new Pad().down(0, p(100, 100), p(160, 100)).move(16, p(100, 130), p(160, 130)).up(60);
    expect(pad.kinds()).toEqual(['scroll']);
  });

  test('lifting one of two fingers does not move the cursor', () => {
    const pad = new Pad()
      .down(0, p(100, 100), p(160, 100))
      .move(16, p(100, 140), p(160, 140))
      .up(30, p(100, 140))
      .move(40, p(120, 160))
      .up(50);
    expect(pad.kinds()).toEqual(['scroll']);
  });

  test('slow two-finger tap is ignored', () => {
    const pad = new Pad().down(0, p(100, 100), p(160, 100)).up(600);
    expect(pad.out).toEqual([]);
  });
});
