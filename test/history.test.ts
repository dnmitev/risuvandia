import assert from 'node:assert/strict';
import { test } from 'node:test';
import { History, type Patch } from '../src/history.ts';

// A "page" of single pixels; each patch covers one of them.
function setup(budget?: number) {
  const page = [0, 0, 0];
  const patch = (x: number, value: number) =>
    ({ x, y: 0, image: { data: new Uint8ClampedArray(4).fill(value) } }) as unknown as Patch;
  const history = new History(({ x, image }) => {
    const replaced = patch(x, page[x]!);
    page[x] = image.data[0]!;
    return replaced;
  }, budget);
  const paint = (x: number, value: number) => {
    history.push(patch(x, page[x]!));
    page[x] = value;
  };
  return { page, history, paint };
}

test('undo and redo walk through every step and stop at the ends', () => {
  const { page, history, paint } = setup();
  assert.equal(history.undo(), false);
  paint(0, 1); paint(0, 2); paint(1, 3);
  for (let round = 0; round < 2; round++) {
    assert.ok(history.undo()); assert.deepEqual(page, [2, 0, 0]);
    assert.ok(history.undo()); assert.deepEqual(page, [1, 0, 0]);
    assert.ok(history.undo()); assert.deepEqual(page, [0, 0, 0]);
    assert.equal(history.undo(), false);
    assert.equal(history.canUndo, false);
    while (history.redo());
    assert.deepEqual(page, [2, 3, 0]);
    assert.equal(history.canRedo, false);
  }
});

test('a new step clears redo', () => {
  const { page, history, paint } = setup();
  paint(0, 1); history.undo(); paint(1, 5);
  assert.equal(history.canRedo, false);
  history.undo();
  assert.deepEqual(page, [0, 0, 0]);
});

test('over budget the oldest steps go, the newest always stays', () => {
  const { page, history, paint } = setup(8);
  paint(0, 1); paint(0, 2); paint(0, 3);
  while (history.undo());
  assert.deepEqual(page, [1, 0, 0]);

  const tiny = setup(1);
  tiny.paint(0, 1); tiny.paint(0, 2);
  assert.ok(tiny.history.undo());
  assert.equal(tiny.page[0], 1);
});
