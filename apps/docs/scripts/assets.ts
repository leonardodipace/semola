// Generates static brand assets: subset fonts into src/fonts/ (Vite hashes
// them), logo sizes, favicons, touch icons,
// the web manifest, and the logo files in design/logo/.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import subsetFont from "subset-font";

const root = join(import.meta.dir, "..");
const pub = join(root, "public");
const logoDir = join(root, "design/logo");
const fontDir = join(root, "src/fonts");
mkdirSync(fontDir, { recursive: true });
mkdirSync(logoDir, { recursive: true });

// Printable ASCII, Latin-1 letters for names, and the typographic marks the
// copy uses. Variation axes (weight, optical size) are kept.
const GLYPHS = [
  ...Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index)),
  ..."©®°±·×÷àáâäçèéêëìíîïñòóôöùúûüÀÉ",
  ..."‘’“”–—…•→←↑↓⌘⌥⇧↵✓✗·",
].join("");
for (const [from, to] of [
  ["@fontsource-variable/inter/files/inter-latin-opsz-normal.woff2", "inter.woff2"],
  ["@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2", "jetbrains-mono.woff2"],
] as const) {
  const source = readFileSync(join(root, "node_modules", from));
  const subset = await subsetFont(source, GLYPHS, { targetFormat: "woff2" });
  writeFileSync(join(fontDir, to), subset);
  console.log(`assets: ${to} ${source.byteLength} -> ${subset.byteLength} bytes`);
}

const INK = "#0e0e0d"; // oklch(0.155 0.004 85), the dark theme background

// The logo is the project's own: logo.png at the repository root, also used by
// the README. Every size the site needs is rendered from that one file.
const logoPath = join(root, "..", "..", "logo.png");
const logo = readFileSync(logoPath);
const logoHref = `data:image/png;base64,${logo.toString("base64")}`;

const png = (svg: string, width: number) =>
  new Resvg(svg, { fitTo: { mode: "width", value: width }, imageRendering: 0, shapeRendering: 2 }).render().asPng();

// The logo alone on a transparent square, at any pixel size.
const logoSvg = (size: number) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}" viewBox="0 0 256 256">
  <image width="256" height="256" xlink:href="${logoHref}"/>
</svg>`;

// App icon: the logo on a dark tile with a warm glow. `scale` leaves room for
// platform masks (maskable icons keep content inside the central 80% circle).
const tileSvg = (size: number, scale: number) => {
  const inner = size * scale;
  const offset = (size - inner) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs><radialGradient id="g" cx="50%" cy="40%" r="60%"><stop offset="0" stop-color="#ecc85c" stop-opacity="0.22"/><stop offset="1" stop-color="#ecc85c" stop-opacity="0"/></radialGradient></defs>
  <rect width="${size}" height="${size}" fill="${INK}"/>
  <rect width="${size}" height="${size}" fill="url(#g)"/>
  <image x="${offset}" y="${offset}" width="${inner}" height="${inner}" xlink:href="${logoHref}"/>
</svg>`;
};

// ICO with a single embedded 32px PNG (supported by every current browser).
const ico = (pngData: Uint8Array) => {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(32, 6);
  header.writeUInt8(32, 7);
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngData.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, Buffer.from(pngData)]);
};

// Nav and footer sizes (28px at 1x, 2x, 3x). They live in src/ so Vite hashes them.
const brandDir = join(root, "src/assets/brand");
mkdirSync(brandDir, { recursive: true });
for (const size of [28, 56, 84]) writeFileSync(join(brandDir, `logo-${size}.png`), png(logoSvg(size), size));
writeFileSync(join(brandDir, "logo-256.png"), logo);

writeFileSync(join(pub, "favicon.ico"), ico(png(logoSvg(32), 32)));
writeFileSync(join(pub, "favicon-96.png"), png(logoSvg(96), 96));
writeFileSync(join(pub, "apple-touch-icon.png"), png(tileSvg(180, 0.78), 180));
writeFileSync(join(pub, "icon-192.png"), png(tileSvg(192, 0.66), 192));
writeFileSync(join(pub, "icon-512.png"), png(tileSvg(512, 0.66), 512));
rmSync(join(pub, "favicon.svg"), { force: true });
writeFileSync(
  join(pub, "site.webmanifest"),
  `${JSON.stringify(
    {
      name: "Semola",
      short_name: "Semola",
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
      ],
      theme_color: INK,
      background_color: INK,
      display: "standalone",
    },
    null,
    2,
  )}
`,
);

// design/logo: the source file and the derived app icon, for reference.
for (const name of readdirSync(logoDir)) rmSync(join(logoDir, name));
writeFileSync(join(logoDir, "logo.png"), logo);
writeFileSync(join(logoDir, "app-icon-512.png"), png(tileSvg(512, 0.66), 512));
console.log("assets: ok");
