import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshSize, reframe } from '../src/reframe.ts';

const page = { x: 0, y: 0, ...freshSize(360, 450) };

test('an empty page takes the shape of the screen', () => {
  const { w, h } = reframe(page, null, 600, 150);
  assert.deepEqual({ w, h }, freshSize(600, 150));
});

test('turning there and back gives the same page', () => {
  const used = { x: 20, y: 30, w: 400, h: 500 };
  const turned = reframe(page, used, 600, 150);
  const move = (r: typeof used) => ({ ...r, x: r.x - turned.x, y: r.y - turned.y });
  const back = reframe(move(page), move(used), 360, 450);
  assert.deepEqual(back, move(page));
});

test('the drawing always stays on the page, which fills the screen up to a size limit', () => {
  for (const used of [{ x: 0, y: 0, w: 10, h: 10 }, { x: 900, y: 1200, w: 220, h: 200 }, page]) {
    for (const [width, height] of [[600, 150], [150, 600], [848, 440], [500, 500]] as const) {
      const r = reframe(page, used, width, height);
      assert.ok(r.x <= used.x && r.y <= used.y && r.x + r.w >= used.x + used.w && r.y + r.h >= used.y + used.h);
      assert.ok(r.w * r.h <= 6e6);
      if (r.w * r.h < 5.9e6) assert.ok(Math.abs(r.w / r.h / (width / height) - 1) < .01);
    }
  }
});
