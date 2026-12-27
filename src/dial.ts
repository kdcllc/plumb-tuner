/** The plumb line: a weight on a cord that hangs straight down when the note is in tune. */

const PIVOT = { x: 200, y: 4 };
const RADIUS = 268;
const DEGREES_PER_CENT = 0.6; // 50 cents = 30 degrees
const TRACE_MS = 3000;
const TRACE_RISE = 150; // how far the oldest point has risen towards the pivot
const TRACE_GAP_MS = 250; // a longer silence breaks the trace

export interface DialParts {
  line: SVGGElement;
  ticks: SVGGElement;
  zone: SVGPathElement;
  trace: SVGPathElement;
}

export class Dial {
  private shown = 0;
  private goal = 0;
  private trail: { at: number; cents: number }[] = [];

  constructor(private readonly parts: DialParts) {
    const marks: string[] = [];
    for (let cents = -50; cents <= 50; cents += 5) {
      const long = cents % 25 === 0;
      const [a, b] = [point(cents, RADIUS), point(cents, RADIUS + (long ? 12 : 6))];
      marks.push(`<path d="M${xy(a)}L${xy(b)}"${long ? ' class="long"' : ''}/>`);
      if (Math.abs(cents) === 50) {
        const at = point(cents, RADIUS + 26);
        marks.push(`<text x="${at.x.toFixed(1)}" y="${(at.y + 12).toFixed(1)}">${cents > 0 ? '+50' : '−50'}</text>`);
      }
    }
    parts.ticks.innerHTML = marks.join('');
  }

  /** Nothing moves any more, so there is nothing to draw until the next reading. */
  get atRest(): boolean {
    return this.shown === this.goal && this.trail.length === 0;
  }

  /** Marks the stretch of the scale that counts as in tune. */
  setTolerance(cents: number): void {
    const corners = [
      point(-cents, RADIUS - 4),
      point(cents, RADIUS - 4),
      point(cents, RADIUS + 14),
      point(-cents, RADIUS + 14),
    ];
    this.parts.zone.setAttribute('d', `M${corners.map(xy).join('L')}Z`);
  }

  /**
   * Eases the line towards the reading, or to hang straight for null. Only a live reading adds to
   * the trace. With `still` (reduced motion) the line moves at once.
   */
  draw(cents: number | null, live: boolean, now: number, elapsed: number, still: boolean): void {
    this.goal = Math.max(-50, Math.min(50, cents ?? 0));
    this.shown += (this.goal - this.shown) * (still ? 1 : 1 - Math.exp(-elapsed / 70));
    if (Math.abs(this.goal - this.shown) < 0.02) this.shown = this.goal;
    // Flat leans left. A positive SVG turn moves the hanging weight to the left.
    const turn = (-this.shown * DEGREES_PER_CENT).toFixed(2);
    this.parts.line.setAttribute('transform', `rotate(${turn} ${PIVOT.x} ${PIVOT.y})`);

    if (live) this.trail.push({ at: now, cents: this.goal });
    this.trail = this.trail.filter(({ at }) => now - at < TRACE_MS);
    let before = -Infinity;
    const path = this.trail.map(({ at, cents }) => {
      const step = at - before > TRACE_GAP_MS ? 'M' : 'L';
      before = at;
      return step + xy(point(cents, RADIUS - 6 - ((now - at) / TRACE_MS) * TRACE_RISE));
    });
    this.parts.trace.setAttribute('d', path.join(''));
  }

  clearTrace(): void {
    this.trail = [];
  }
}

/** Flat notes lie to the left, sharp ones to the right. */
function point(cents: number, radius: number): { x: number; y: number } {
  const angle = (cents * DEGREES_PER_CENT * Math.PI) / 180;
  return { x: PIVOT.x + radius * Math.sin(angle), y: PIVOT.y + radius * Math.cos(angle) };
}

const xy = (p: { x: number; y: number }) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
