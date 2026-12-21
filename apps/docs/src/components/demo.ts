// Timing for the parts of a DemoFrame diagram. Times are seconds from the start of a pass.

/** A part that appears at `from` and, when `to` is given, leaves at `to`. Without `to` it is in the last frame. */
export const at = (classes: string, from: number, to?: number, style = "") => ({
  class: `${classes} t${to === undefined ? "" : " o"}`,
  style: [`--in: ${from}s`, to === undefined ? "" : `--out: ${to}s`, style].filter(Boolean).join("; "),
});

/** A bar that fills to `scale` over `seconds` from `from`, and leaves at `to` when given. */
export const bar = (classes: string, from: number, seconds: number, scale = 1, to?: number) => ({
  class: `${classes} grow${to === undefined ? "" : " o"}`,
  style: [`--in: ${from}s`, `--d: ${seconds}s`, `--to: ${scale}`, to === undefined ? "" : `--out: ${to}s`].filter(Boolean).join("; "),
});

/** Status lines: each shows from its time until the next one starts. */
export const lines = <T extends { at: number }>(items: T[]) => items.map((item, index) => ({ ...item, until: items[index + 1]?.at }));

const NUMBER = /-?\d+(?:\.\d+)?/g;

/**
 * How a rider follows one wire. A wire is "M x y L x y" or "M x y C x y x y x y" in a 100x100
 * box stretched over the stage. Moving x and y on separate layers, each eased by its own
 * axis of the curve, traces the curve exactly: for a cubic Bézier, one axis against time
 * is cubic-bezier(1/3, a, 2/3, b), where a and b are its control points scaled to 0..1.
 */
const follow = (wire: string, prefix: string) => {
  const numbers = (wire.match(NUMBER) ?? []).map(Number);
  const [x0 = 0, y0 = 0] = numbers;
  const [x3 = 0, y3 = 0] = numbers.slice(-2);
  const isCurve = numbers.length === 8;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = numbers.slice(2, 6);

  const ease = (start: number, first: number, second: number, end: number) => {
    if (!isCurve || end === start) return "linear";

    const scale = (value: number) => Number(((value - start) / (end - start)).toFixed(4));

    return `cubic-bezier(0.3333, ${scale(first)}, 0.6667, ${scale(second)})`;
  };

  return [
    `--${prefix}x0: ${x0}%`,
    `--${prefix}y0: ${y0}%`,
    `--${prefix}x1: ${x3}%`,
    `--${prefix}y1: ${y3}%`,
    `--${prefix}ex: ${ease(x0, x1, x2, x3)}`,
    `--${prefix}ey: ${ease(y0, y1, y2, y3)}`,
  ];
};

/** Style for a rider that leaves at `start` along a wire, given for the wide and the narrow layout. */
export const ride = (start: number, wide: string, narrow: string, seconds?: number) =>
  [`--at: ${Number(start.toFixed(3))}s`, seconds === undefined ? "" : `--d: ${seconds}s`, ...follow(wide, "w"), ...follow(narrow, "n")]
    .filter(Boolean)
    .join("; ");
