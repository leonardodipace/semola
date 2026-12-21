// Times are seconds from the start of a DemoFrame pass.

// Without `to` the part stays in the last frame, so it shows at rest.
export const at = (classes: string, from: number, to?: number, style = "") => {
  let className = `${classes} t`;
  const styles = [`--in: ${from}s`];

  if (to !== undefined) {
    className += " o";
    styles.push(`--out: ${to}s`);
  }

  if (style) styles.push(style);

  return { class: className, style: styles.join("; ") };
};

export const bar = (classes: string, from: number, seconds: number, scale = 1, to?: number) => {
  let className = `${classes} grow`;
  const styles = [`--in: ${from}s`, `--d: ${seconds}s`, `--to: ${scale}`];

  if (to !== undefined) {
    className += " o";
    styles.push(`--out: ${to}s`);
  }

  return { class: className, style: styles.join("; ") };
};

export const lines = <T extends { at: number }>(items: T[]) => items.map((item, index) => ({ ...item, until: items[index + 1]?.at }));

const NUMBER = /-?\d+(?:\.\d+)?/g;

// Easing x and y on separate layers with cubic-bezier(1/3, a, 2/3, b) traces a cubic Bezier wire exactly.
const follow = (wire: string, prefix: string) => {
  const numbers = (wire.match(NUMBER) ?? []).map(Number);
  const [x0 = 0, y0 = 0] = numbers;
  const [x3 = 0, y3 = 0] = numbers.slice(-2);
  const isCurve = numbers.length === 8;
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = numbers.slice(2, 6);

  const ease = (start: number, first: number, second: number, end: number) => {
    if (!isCurve) return "linear";
    if (end === start) return "linear";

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

export const ride = (start: number, wide: string, narrow: string, seconds?: number) => {
  const styles = [`--at: ${Number(start.toFixed(3))}s`];

  if (seconds !== undefined) styles.push(`--d: ${seconds}s`);

  return [...styles, ...follow(wide, "w"), ...follow(narrow, "n")].join("; ");
};
