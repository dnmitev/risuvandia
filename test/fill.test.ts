import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fill, type Pixels } from '../src/fill.ts';

const RED = [255, 0, 0], BLUE = [0, 0, 255], YELLOW = [255, 255, 0];
const paper = (width: number, height: number): Pixels =>
  ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
const at = ({ data, width }: Pixels, x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

/** An antialiased black ring, like the brush would leave. */
function ring(side: number, radius: number, thickness: number) {
  const pixels = paper(side, side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const off = Math.abs(Math.hypot(x + .5 - side / 2, y + .5 - side / 2) - radius);
      pixels.data[(y * side + x) * 4 + 3] = 255 * Math.max(0, Math.min(1, thickness / 2 + .5 - off));
    }
  }
  return pixels;
}

test('fills paper inside a ring without leaking or leaving a halo', () => {
  const pixels = ring(200, 80, 6);
  const area = fill(pixels, 100, 100, RED)!;
  assert.deepEqual(at(pixels, 100, 100), [...RED, 255]);
  assert.equal(at(pixels, 2, 2)[3], 0);
  assert.ok(area.x > 15 && area.x + area.w < 185);
  for (let x = 100; x < 180; x++) {
    const [, green, blue, alpha] = at(pixels, x, 100);
    assert.deepEqual([green, blue, alpha], [0, 0, 255], `x=${x}`);
  }
});

test('refilling replaces the old colour at the edge too and never eats the line', () => {
  const pixels = ring(200, 80, 6);
  fill(pixels, 100, 100, RED);
  const first = pixels.data.slice();
  for (let n = 0; n < 10; n++) {
    fill(pixels, 100, 100, BLUE);
    for (let i = 0; i < pixels.data.length; i += 4) assert.ok(pixels.data[i]! <= 2, `red left at ${i / 4}`);
    fill(pixels, 100, 100, YELLOW);
    fill(pixels, 100, 100, RED);
  }
  const drift = first.reduce((most, value, i) => Math.max(most, Math.abs(value - pixels.data[i]!)), 0);
  assert.ok(drift <= 40, `drift ${drift}`);
});

test('recolouring ink keeps its soft edge', () => {
  const pixels = ring(200, 80, 12);
  const alpha = pixels.data.filter((_, i) => i % 4 === 3);
  fill(pixels, 180, 100, RED);
  assert.deepEqual(pixels.data.filter((_, i) => i % 4 === 3), alpha);
  assert.deepEqual(at(pixels, 180, 100), [...RED, 255]);
});

test('nothing to do returns null', () => {
  const pixels = paper(20, 20);
  assert.deepEqual(fill(pixels, 5, 5, RED), { x: 0, y: 0, w: 20, h: 20 });
  assert.equal(fill(pixels, 5, 5, RED), null);
  assert.equal(fill(pixels, -1, 5, BLUE), null);
});

test('a whole page is quick', () => {
  const pixels = paper(1400, 875);
  const start = performance.now();
  fill(pixels, 700, 400, RED);
  fill(pixels, 700, 400, BLUE);
  const time = performance.now() - start;
  assert.ok(time < 1000, `${time} ms`);
});
