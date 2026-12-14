/**
 * The app icon is the "Espiando" mascot (Figma "Marca · ícone do app", 200:308402), the same art at every size.
 *
 * ICON-MAC still holds: macOS 27 scales the artwork into its own 824 px tile and applies the Apple grid margin
 * itself, so no master carries a margin (an inset tile renders 32% smaller). The tile is a rounded square drawn to
 * the edges of the canvas, on a light ground that stands off the Dock's dark background.
 *
 * These tests read the shipped PNG/ICNS/ICO files, so they fail if the generated set drifts from the master.
 */
import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

const icons = join(import.meta.dir, "..", "src-tauri", "icons");
const appPublic = join(import.meta.dir, "..", "..", "app", "public");

type Bitmap = {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel, row-major. */
  pixels: Uint8Array;
};

/** Minimal PNG reader for the 8-bit RGBA files rsvg-convert writes (single IDAT stream, no interlacing). */
function readPng(path: string): Bitmap {
  const file = readFileSync(path);
  if (file.toString("ascii", 1, 4) !== "PNG")
    throw new Error(`${path} is not a PNG`);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (offset < file.length) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("ascii", offset + 4, offset + 8);
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8 || colorType !== 6) {
        throw new Error(
          `${path} must be 8-bit RGBA, got depth ${bitDepth} type ${colorType}`,
        );
      }
      if (data[12] !== 0) throw new Error(`${path} is interlaced`);
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") break;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const pixels = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? out[i - 4] : 0;
      const up = previous[i];
      const upLeft = i >= 4 ? previous[i - 4] : 0;
      let value = line[i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[i] = value & 0xff;
    }
    previous = out;
  }
  return { width, height, pixels };
}

const png = (name: string) => readPng(join(icons, name));

function pixel(bitmap: Bitmap, x: number, y: number) {
  const i = (y * bitmap.width + x) * 4;
  return Array.from(bitmap.pixels.subarray(i, i + 4));
}

const lightness = ([r, g, b]: number[]) =>
  (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

test("every master is square, has no baked-in margin and keeps its rounded corners", () => {
  for (const [name, size] of [
    ["32x32.png", 32],
    ["64x64.png", 64],
    ["128x128.png", 128],
    ["128x128@2x.png", 256],
    ["icon.png", 1024],
  ] as const) {
    const bitmap = png(name);
    expect([bitmap.width, bitmap.height], name).toEqual([size, size]);
    const mid = Math.floor(size / 2);
    // the tile reaches every edge: an inset master renders smaller than its Dock neighbours
    for (const [x, y] of [
      [mid, 0],
      [mid, size - 1],
      [0, mid],
      [size - 1, mid],
    ]) {
      expect(
        pixel(bitmap, x, y)[3],
        `${name} edge at ${x},${y}`,
      ).toBeGreaterThan(200);
    }
    // the corner is outside the rounded tile
    expect(pixel(bitmap, 0, 0)[3], `${name} corner`).toBeLessThan(40);
  }
});

test("the ground is lifted off the Dock background, not the same colour as it", () => {
  const bitmap = png("128x128.png");
  expect(lightness(pixel(bitmap, 64, 2))).toBeGreaterThan(0.6);
});

test("the mascot is there at every size: the blue body fills the middle of the tile", () => {
  for (const name of ["32x32.png", "128x128.png", "icon.png"]) {
    const bitmap = png(name);
    const [r, g, b] = pixel(
      bitmap,
      Math.floor(bitmap.width / 2),
      Math.floor(bitmap.height * 0.55),
    );
    expect(b, `${name} body is blue`).toBeGreaterThan(r + 40);
    expect(b, `${name} body is blue`).toBeGreaterThan(g);
  }
});

test("the icns carries every frame the Dock picks from, up to 1024", () => {
  const file = readFileSync(join(icons, "icon.icns"));
  expect(file.toString("ascii", 0, 4)).toBe("icns");
  const types = new Set<string>();
  for (let offset = 8; offset < file.length; ) {
    types.add(file.toString("ascii", offset, offset + 4));
    offset += file.readUInt32BE(offset + 4);
  }
  for (const type of [
    "ic04",
    "ic05",
    "ic07",
    "ic08",
    "ic09",
    "ic10",
    "ic11",
    "ic12",
    "ic13",
    "ic14",
  ])
    expect(types.has(type), `icns frame ${type}`).toBe(true);
});

test("the set is present at every size Tauri and Windows ask for", () => {
  for (const name of [
    "icon.png",
    "32x32.png",
    "64x64.png",
    "128x128.png",
    "128x128@2x.png",
    "icon.icns",
    "icon.ico",
    "StoreLogo.png",
    "Square30x30Logo.png",
    "Square44x44Logo.png",
    "Square71x71Logo.png",
    "Square89x89Logo.png",
    "Square107x107Logo.png",
    "Square142x142Logo.png",
    "Square150x150Logo.png",
    "Square284x284Logo.png",
    "Square310x310Logo.png",
  ]) {
    expect(
      statSync(join(icons, name)).size,
      `${name} is empty`,
    ).toBeGreaterThan(512);
  }
  // the browser tab and the phone home screen come from the same master
  expect(readPng(join(appPublic, "icon-512.png")).width).toBe(512);
  expect(readPng(join(appPublic, "apple-touch-icon.png")).width).toBe(180);
});
