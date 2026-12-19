/**
 * A trace axis, as trace viewers draw one: busy stretches to scale, idle
 * stretches collapsed into fixed-width breaks. Shared by the demos' build-time
 * markup and their client scripts, so both place a time at the same x.
 */
export type Piece = { from: number; to: number; width: number; gap?: boolean };

/** Where `time` falls on the axis, from 0 to 1. */
export const axisX = (pieces: Piece[], time: number) => {
  const total = pieces.reduce((sum, piece) => sum + piece.width, 0);
  let offset = 0;
  for (const piece of pieces) {
    if (time <= piece.to) {
      const share = piece.to === piece.from ? 1 : Math.max(0, (time - piece.from) / (piece.to - piece.from));
      return (offset + share * piece.width) / total;
    }
    offset += piece.width;
  }
  return 1;
};

/** Round tick values for a stretch, about `count` of them. */
export const ticksFor = (from: number, to: number, count = 4) => {
  const raw = (to - from) / count;
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((value) => value >= raw) ?? 1000;
  const ticks: number[] = [];
  for (let value = Math.ceil(from / step) * step; value < to; value += step) ticks.push(value);
  return ticks;
};

/** A stretch drawn to scale, padded and rounded to `round` ms. */
export const stretch = (from: number, to: number, pad: number, round: number): Piece => {
  const start = Math.floor((from - pad) / round) * round;
  const end = Math.ceil((to + pad) / round) * round;
  return { from: start, to: end, width: end - start };
};
