declare module "subset-font" {
  const subsetFont: (
    font: Buffer,
    text: string,
    options?: { targetFormat?: "sfnt" | "woff" | "woff2"; preserveNameIds?: number[]; variationAxes?: Record<string, number | { min: number; max: number }> },
  ) => Promise<Buffer>;
  export default subsetFont;
}
