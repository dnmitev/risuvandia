import { fill, type Rect } from './fill.ts';
import { History, type Patch } from './history.ts';
import { freshSize, PAGE_SIDE, reframe } from './reframe.ts';
import { list, put, remove, type Drawing } from './storage.ts';

interface Point { x: number; y: number }
/** One finger on the page, from touching down to lifting. */
interface Gesture { move(points: Point[]): void; end(): void }
interface Floating extends Rect {
  image: HTMLCanvasElement;
  /** Where the ink was lifted from; a duplicate leaves no hole. */
  hole: Rect | null;
  /** Everything on the visible canvas that differs from `committed`. */
  dirty: Rect;
}

const MARGIN = 12; // keeps the paper's shadow and the resize handle inside the stage
const TAP = 24; // drags shorter than this count as a tap
const MIN_SELECTION = 48;

// Outlines in a 1×1 box.
const SHAPES: Record<string, string> = {
  line: 'M0 0L1 1',
  rect: 'M0 0H1V1H0Z',
  ellipse: 'M0 .5A.5 .5 0 0 1 1 .5A.5 .5 0 0 1 0 .5Z',
  triangle: 'M.5 0L1 1H0Z',
  star: 'M.5 0L.639 .352L1 .382L.725 .63L.809 1L.5 .802L.191 1L.275 .63L0 .382L.361 .352Z',
  heart: 'M.5 1C.1 .7 0 .5 0 .3C0 .1 .13 0 .27 0C.38 0 .47 .07 .5 .2C.53 .07 .62 0 .73 0C.87 0 1 .1 1 .3C1 .5 .9 .7 .5 1Z',
};

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const $$ = (selector: string) => document.querySelectorAll<HTMLElement>(selector);

const stage = $('#stage');
const canvas = $<HTMLCanvasElement>('#canvas');
const frame = $('#selection');
const handle = $('#resize');
const bar = $('#selection-bar');
const customColor = $<HTMLInputElement>('#custom-color');
const gallery = $<HTMLDialogElement>('#gallery');
const confirmation = $<HTMLDialogElement>('#confirm');

const context = canvas.getContext('2d')!;
const committedCanvas = document.createElement('canvas');
const committed = committedCanvas.getContext('2d', { willReadFrequently: true })!;

let tool = 'brush';
let stamp = '';
let color = '#000000';
let size = 14;
let hue = 0;

let gesture: Gesture | null = null;
let pointer = -1;
let floating: Floating | null = null;
let busy = false; // the page is being swapped for another one
let used: Rect | null = null; // every place drawn on, undone steps too: the page never shrinks past it
let anchor: Rect = { x: 0, y: 0, w: 1, h: 1 }; // the page as it was when last drawn on
let view = { left: 0, top: 0, scale: 1 };

// ---------- Rectangles ----------

const around = (a: Point, b: Point, pad: number): Rect => ({
  x: Math.min(a.x, b.x) - pad,
  y: Math.min(a.y, b.y) - pad,
  w: Math.abs(a.x - b.x) + 2 * pad,
  h: Math.abs(a.y - b.y) + 2 * pad,
});

function union(a: Rect, b: Rect | null): Rect {
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Whole pixels inside the page, or null when nothing is left. */
function clip(rect: Rect): Rect | null {
  const x = Math.max(0, Math.floor(rect.x)), y = Math.max(0, Math.floor(rect.y));
  const w = Math.min(canvas.width, Math.ceil(rect.x + rect.w)) - x;
  const h = Math.min(canvas.height, Math.ceil(rect.y + rect.h)) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

const page = (): Rect => ({ x: 0, y: 0, w: canvas.width, h: canvas.height });

/** The part of `area` that has something drawn in it. */
function inkBounds(area: Rect): Rect | null {
  const { data } = committed.getImageData(area.x, area.y, area.w, area.h);
  let left = area.w, top = area.h, right = -1, bottom = -1;
  for (let y = 0, i = 3; y < area.h; y++) {
    for (let x = 0; x < area.w; x++, i += 4) {
      if (data[i]! <= 16) continue; // invisible dust left by the eraser's soft edge
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null
    : { x: area.x + left, y: area.y + top, w: right - left + 1, h: bottom - top + 1 };
}

// ---------- Page and history ----------

const steps = () => new History((patch: Patch) => {
  const { image, x, y } = patch;
  const replaced = committed.getImageData(x, y, image.width, image.height);
  committed.putImageData(image, x, y);
  context.putImageData(image, x, y);
  return { image: replaced, x, y };
});
let history = steps();

/** Throws away whatever is drawn in `rect` but not committed. */
function restore(rect: Rect) {
  const area = clip(rect);
  if (!area) return;
  const { x, y, w, h } = area;
  context.clearRect(x, y, w, h);
  context.drawImage(committedCanvas, x, y, w, h, x, y, w, h);
}

/** Makes what is drawn in `rect` permanent, as one undo step. */
function commit(rect: Rect) {
  const area = clip(rect);
  if (area) {
    const { x, y, w, h } = area;
    const before = committed.getImageData(x, y, w, h);
    committed.clearRect(x, y, w, h);
    committed.drawImage(canvas, x, y, w, h, x, y, w, h);
    const old = new Uint32Array(before.data.buffer);
    const now = new Uint32Array(committed.getImageData(x, y, w, h).data.buffer);
    // An undo step that visibly does nothing would only confuse.
    if (now.some((value, i) => value !== old[i])) {
      history.push({ image: before, x, y });
      used = union(area, used);
      anchor = page();
      changed();
    }
  }
  updateButtons();
}

function updateButtons() {
  $<HTMLButtonElement>('[data-action=undo]').disabled = !floating && !history.canUndo;
  $<HTMLButtonElement>('[data-action=redo]').disabled = !!floating || !history.canRedo;
}

function undo() {
  finish();
  if (floating) dropFloating();
  else if (history.undo()) changed();
  updateButtons();
}

function redo() {
  finish();
  if (!floating && history.redo()) changed();
  updateButtons();
}

function setPage(width: number, height: number) {
  canvas.width = committedCanvas.width = width;
  canvas.height = committedCanvas.height = height;
  history = steps();
  used = null;
  anchor = page();
  updateButtons();
  layout();
}

/** After the device is turned, gives the paper the new shape of the stage around the same drawing. */
function fitPage() {
  const width = stage.clientWidth - 2 * MARGIN, height = stage.clientHeight - 2 * MARGIN;
  if (width < 50 || height < 50) return;
  const ratio = (canvas.width / canvas.height) / (width / height);
  if (ratio > 0.95 && ratio < 1.05) return; // an address bar sliding away is not worth it
  finish();
  const { x, y, w, h } = reframe(anchor, floating ? union(floating, used) : used, width, height);
  if (w === canvas.width && h === canvas.height) return;
  const copy = document.createElement('canvas');
  copy.width = w;
  copy.height = h;
  copy.getContext('2d', { willReadFrequently: true })!.drawImage(committedCanvas, -x, -y);
  canvas.width = committedCanvas.width = w;
  canvas.height = committedCanvas.height = h;
  committed.drawImage(copy, 0, 0);
  context.drawImage(copy, 0, 0);
  const moved = (rect: Rect): Rect => ({ ...rect, x: rect.x - x, y: rect.y - y });
  history.shift(-x, -y);
  used = used && moved(used);
  anchor = moved(anchor);
  if (floating) {
    floating.x -= x;
    floating.y -= y;
    floating.hole &&= moved(floating.hole);
    floating.dirty = page();
  }
}

function resized() {
  fitPage();
  layout();
  if (floating) drawFloating();
}

function layout() {
  const { clientWidth, clientHeight } = stage;
  const scale = Math.max(0.01, Math.min(
    (clientWidth - 2 * MARGIN) / canvas.width, (clientHeight - 2 * MARGIN) / canvas.height));
  view = {
    scale,
    left: (clientWidth - canvas.width * scale) / 2,
    top: (clientHeight - canvas.height * scale) / 2,
  };
  place(canvas, page());
  if (floating) place(frame, floating);
}

function place(element: HTMLElement, rect: Rect) {
  element.style.left = `${view.left + rect.x * view.scale}px`;
  element.style.top = `${view.top + rect.y * view.scale}px`;
  element.style.width = `${rect.w * view.scale}px`;
  element.style.height = `${rect.h * view.scale}px`;
}

// ---------- Drawing ----------

function drawStroke(start: Point): Gesture {
  const erasing = tool === 'eraser', rainbow = tool === 'rainbow';
  const ink = color, width = size;
  let last = start, middle = start;
  let dirty = around(start, start, width);

  const draw = (path: () => void) => {
    context.save();
    context.lineWidth = width;
    context.lineCap = context.lineJoin = 'round';
    context.strokeStyle = context.fillStyle = rainbow ? `hsl(${hue} 95% 55%)` : ink;
    if (erasing) context.globalCompositeOperation = 'destination-out';
    context.beginPath();
    path();
    context.restore();
  };
  const curve = (to: Point) => {
    const from = middle, control = last;
    const length = Math.hypot(control.x - from.x, control.y - from.y) + Math.hypot(to.x - control.x, to.y - control.y);
    const parts = rainbow ? Math.ceil(length / 8) : 1;
    let { x, y } = from;
    for (let n = 1; n <= parts; n++) {
      draw(() => {
        context.moveTo(x, y);
        if (parts === 1) context.quadraticCurveTo(control.x, control.y, to.x, to.y);
        else {
          const t = n / parts, s = 1 - t;
          x = s * s * from.x + 2 * s * t * control.x + t * t * to.x;
          y = s * s * from.y + 2 * s * t * control.y + t * t * to.y;
          context.lineTo(x, y);
        }
        context.stroke();
      });
      if (rainbow) hue = (hue + length / parts / 3) % 360;
    }
    middle = to;
  };

  draw(() => {
    context.arc(start.x, start.y, width / 2, 0, 2 * Math.PI);
    context.fill();
  });
  return {
    move(points) {
      for (const point of points) {
        curve({ x: (last.x + point.x) / 2, y: (last.y + point.y) / 2 });
        last = point;
        dirty = union(dirty, around(point, point, width));
      }
    },
    end() {
      if (middle !== last) curve(last);
      commit(dirty);
    },
  };
}

function drawShape(start: Point): Gesture {
  const outline = new Path2D(SHAPES[tool]);
  const isLine = tool === 'line', ink = color, width = size;
  let end = start;
  let dirty: Rect = { ...start, w: 0, h: 0 };

  const draw = (from: Point, to: Point) => {
    restore(dirty);
    const box = around(from, to, 0);
    const path = new Path2D();
    path.addPath(outline, isLine
      ? { a: to.x - from.x, d: to.y - from.y, e: from.x, f: from.y }
      : { a: Math.max(box.w, TAP), d: Math.max(box.h, TAP), e: box.x, f: box.y });
    context.save();
    context.strokeStyle = ink;
    context.lineWidth = width;
    context.lineCap = context.lineJoin = 'round';
    context.stroke(path);
    context.restore();
    dirty = around(from, { x: Math.max(to.x, box.x + TAP), y: Math.max(to.y, box.y + TAP) }, width);
    dirty = union(dirty, around(from, to, width));
  };
  return {
    move(points) {
      end = points.at(-1)!;
      draw(start, end);
    },
    end() {
      if (Math.hypot(end.x - start.x, end.y - start.y) < TAP) {
        const half = 90 + width;
        const rise = isLine ? 0 : half;
        draw({ x: start.x - half, y: start.y - rise }, { x: start.x + half, y: start.y + rise });
      }
      commit(dirty);
    },
  };
}

function placeSticker(start: Point): Gesture {
  const pixels = 60 + (size - 6) * 5.65; // 60 to 320
  const emoji = stamp;
  let dirty: Rect = { ...start, w: 0, h: 0 };
  const draw = (at: Point) => {
    restore(dirty);
    context.save();
    context.font = `${pixels}px sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(emoji, at.x, at.y);
    context.restore();
    dirty = around(at, at, pixels);
  };
  draw(start);
  return { move: (points) => draw(points.at(-1)!), end: () => commit(dirty) };
}

function pour(at: Point) {
  const image = committed.getImageData(0, 0, canvas.width, canvas.height);
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const area = fill(image, at.x, at.y, rgb);
  if (!area) return;
  context.putImageData(image, 0, 0, area.x, area.y, area.w, area.h);
  commit(area);
}

// ---------- Selection ----------

function lasso(start: Point, quiet: boolean): Gesture {
  let area: Rect | null = null;
  handle.hidden = true;
  return {
    move(points) {
      area = clip(around(start, points.at(-1)!, 0));
      frame.hidden = !area;
      if (area) place(frame, area);
    },
    end() {
      frame.hidden = true;
      const tapped = !area || Math.max(area.w, area.h) < TAP;
      const ink = area && !tapped && inkBounds(area);
      if (ink) lift(ink);
      else if (!tapped || !quiet) toast('Тук няма нищо. Огради рисунка!');
    },
  };
}

function lift(area: Rect) {
  $('#toast').hidden = true; // an earlier hint no longer applies
  const image = document.createElement('canvas');
  image.width = area.w;
  image.height = area.h;
  image.getContext('2d')!.drawImage(committedCanvas, -area.x, -area.y);
  floating = { ...area, image, hole: area, dirty: area };
  drawFloating();
}

function drawFloating() {
  const it = floating!;
  // Keeping the middle on the page means it can always be grabbed again.
  it.x = Math.round(Math.max(-it.w / 2, Math.min(canvas.width - it.w / 2, it.x)));
  it.y = Math.round(Math.max(-it.h / 2, Math.min(canvas.height - it.h / 2, it.y)));
  restore(it.dirty);
  if (it.hole) context.clearRect(it.hole.x, it.hole.y, it.hole.w, it.hole.h);
  context.imageSmoothingQuality = 'high';
  context.drawImage(it.image, it.x, it.y, it.w, it.h);
  it.dirty = union({ x: it.x, y: it.y, w: it.w, h: it.h }, it.hole);
  place(frame, it);
  bar.classList.toggle('low', it.y + it.h / 2 < canvas.height / 2); // never on top of what is being moved
  frame.hidden = handle.hidden = bar.hidden = false;
  updateButtons();
}

function releaseFloating() {
  const released = floating;
  floating = null;
  frame.hidden = bar.hidden = true;
  return released;
}

function dropFloating() {
  const dropped = releaseFloating();
  if (dropped) restore(dropped.dirty);
}

function moveFloating(start: Point): Gesture {
  const it = floating!;
  const dx = it.x - start.x, dy = it.y - start.y;
  return {
    move(points) {
      const point = points.at(-1)!;
      it.x = point.x + dx;
      it.y = point.y + dy;
      drawFloating();
    },
    end() {},
  };
}

function scaleFloating(start: Point): Gesture {
  const it = floating!;
  const { x, y, w, h } = it;
  const longest = Math.max(w, h);
  const min = Math.min(1, MIN_SELECTION / longest), max = 2 * PAGE_SIDE / longest;
  return {
    move(points) {
      const point = points.at(-1)!;
      const wanted = Math.max((w + point.x - start.x) / w, (h + point.y - start.y) / h);
      const scale = Math.max(min, Math.min(max, wanted));
      Object.assign(it, { x, y, w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) });
      drawFloating();
    },
    end() {},
  };
}

function duplicate() {
  const it = floating;
  settle();
  if (!it) return;
  const x = it.x + 40, y = it.y + 40;
  floating = { image: it.image, x, y, w: it.w, h: it.h, hole: null, dirty: { x, y, w: 0, h: 0 } };
  drawFloating();
}

function flip() {
  if (!floating) return;
  const image = document.createElement('canvas');
  image.width = floating.image.width;
  image.height = floating.image.height;
  const flipped = image.getContext('2d')!;
  flipped.scale(-1, 1);
  flipped.drawImage(floating.image, -image.width, 0);
  floating.image = image;
  drawFloating();
}

function deleteSelection() {
  const deleted = releaseFloating();
  if (!deleted) return;
  restore(deleted.dirty);
  if (deleted.hole) context.clearRect(deleted.hole.x, deleted.hole.y, deleted.hole.w, deleted.hole.h);
  commit(deleted.dirty);
}

// ---------- Fingers ----------

/** Ends the gesture in progress as if the finger had been lifted. */
function finish() {
  const ended = gesture;
  gesture = null;
  ended?.end();
}

/** Makes everything in progress part of the drawing. */
function settle() {
  finish();
  const settled = releaseFloating();
  if (settled) commit(settled.dirty);
}

function begin(target: Element, at: Point): Gesture | null {
  if (tool === 'select') {
    if (floating && handle.contains(target)) return scaleFloating(at);
    if (floating && frame.contains(target)) return moveFloating(at);
    const wasFloating = !!floating;
    settle();
    return lasso(at, wasFloating);
  }
  if (tool === 'fill') {
    pour(at);
    return null;
  }
  if (tool === 'sticker') return placeSticker(at);
  return tool in SHAPES ? drawShape(at) : drawStroke(at);
}

const toPage = (event: PointerEvent): Point => {
  const box = stage.getBoundingClientRect();
  return {
    x: (event.clientX - box.left - stage.clientLeft - view.left) / view.scale,
    y: (event.clientY - box.top - stage.clientTop - view.top) / view.scale,
  };
};

stage.addEventListener('pointerdown', (event) => {
  const target = event.target as Element;
  if (gesture || busy || event.button !== 0 || target.closest('button, #selection-bar')) return;
  if (document.querySelector(':popover-open')) return; // this tap only closes the menu
  stage.setPointerCapture(event.pointerId);
  pointer = event.pointerId;
  gesture = begin(target, toPage(event));
});
stage.addEventListener('pointermove', (event) => {
  if (!gesture || event.pointerId !== pointer) return;
  const events = event.getCoalescedEvents();
  gesture.move((events.length ? events : [event]).map(toPage));
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  stage.addEventListener(type, (event) => {
    if (event.pointerId === pointer) finish();
  });
}

// ---------- Drawings ----------

let drawing: string = crypto.randomUUID();
let unsaved = false;
let saveTimer = 0;
let saving = Promise.resolve(true);
let warned = false;

function changed() {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}

// Not canvas.toBlob: Chrome puts that off until the page is idle, and the last strokes were lost when the
// app was closed a second later.
function toPng(source: HTMLCanvasElement) {
  const bytes = atob(source.toDataURL('image/png').split(',')[1] ?? '');
  if (!bytes) throw new Error('PNG encoding failed');
  return new Blob([Uint8Array.from(bytes, (char) => char.charCodeAt(0))], { type: 'image/png' });
}

/** Saves run one after another. The pixels and the id are taken now, so a later switch cannot mix them up. */
function save(): Promise<boolean> {
  clearTimeout(saveTimer);
  if (!unsaved) return saving;
  unsaved = false;
  const id = drawing, updated = Date.now();
  let blob: Blob | null = null, failure: unknown;
  try {
    if (inkBounds(page())) blob = toPng(committedCanvas);
  } catch (error) {
    failure = error;
  }
  saving = saving.then(async () => {
    try {
      if (failure) throw failure;
      if (blob) await put({ id, updated, blob });
      else await remove(id); // empty pages would only clutter the gallery
      return true;
    } catch (error) {
      console.error(error);
      if (drawing === id) unsaved = true;
      if (!warned) toast('Не мога да запазя рисунката.');
      warned = true;
      return false;
    }
  });
  return saving;
}

function blankPage() {
  drawing = crypto.randomUUID();
  unsaved = false;
  const { w, h } = freshSize(Math.max(1, stage.clientWidth - 2 * MARGIN), Math.max(1, stage.clientHeight - 2 * MARGIN));
  setPage(w, h);
}

/** Runs `action` once the current drawing is safely stored; nothing can be drawn meanwhile. */
async function afterSaving(action: (saved: boolean) => unknown) {
  if (busy) return;
  settle();
  busy = true;
  try {
    await action(await save());
  } finally {
    busy = false;
  }
}

const newPage = () => afterSaving((saved) => {
  if (saved) {
    const hadInk = inkBounds(page());
    blankPage();
    if (hadInk) toast('Старата рисунка е в „Рисунки“');
  } else {
    context.clearRect(0, 0, canvas.width, canvas.height);
    commit(page());
    toast('Не мога да запазя. Върни рисунката със стрелката!');
  }
});

function show(id: string, image: ImageBitmap) {
  drawing = id;
  unsaved = false;
  setPage(image.width, image.height);
  context.drawImage(image, 0, 0);
  committed.drawImage(image, 0, 0);
  image.close();
  used = inkBounds(page());
  resized();
}

const open = (item: Drawing) => afterSaving(async (saved) => {
  gallery.close();
  if (item.id === drawing) return;
  if (!saved) return toast('Не мога да запазя рисунката.');
  try {
    show(item.id, await createImageBitmap(item.blob));
  } catch (error) {
    console.error(error);
    toast('Не мога да отворя рисунката.');
  }
});

async function reopenLatest() {
  const blank = drawing;
  const [latest] = await list();
  if (!latest) return;
  const image = await createImageBitmap(latest.blob);
  const untouched = drawing === blank && !gesture && !history.canUndo && !history.canRedo;
  if (untouched) show(latest.id, image);
}

let thumbnails: string[] = [];
function clearGallery() {
  thumbnails.forEach((url) => URL.revokeObjectURL(url));
  thumbnails = [];
  $('#gallery-list').replaceChildren();
}
gallery.addEventListener('close', clearGallery);

async function openGallery() {
  settle();
  if (!gallery.open) gallery.showModal();
  await save();
  const items = await list().catch(() => []);
  if (!gallery.open) return;
  clearGallery();
  $('#gallery-empty').hidden = items.length > 0;
  $('#gallery-list').append(...items.map(card));
}

function card(item: Drawing) {
  const element = document.createElement('div');
  element.className = 'card';
  element.innerHTML = `<button class="open" aria-label="Отвори рисунката"><img alt="" loading="lazy" style="background:#fff"></button>
    <button class="trash" aria-label="Изтрий рисунката">🗑️</button>`;
  const url = URL.createObjectURL(item.blob);
  thumbnails.push(url);
  element.querySelector('img')!.src = url;
  element.querySelector<HTMLElement>('.open')!.onclick = () => open(item);
  element.querySelector<HTMLElement>('.trash')!.onclick = async () => {
    if (!await confirmed()) return;
    if (item.id === drawing) blankPage(); // first, so no later save can bring it back
    const deleted = saving.then(() => remove(item.id));
    saving = deleted.then(() => true, () => true);
    try {
      await deleted;
      element.remove();
      $('#gallery-empty').hidden = $('#gallery-list').childElementCount > 0;
    } catch (error) {
      console.error(error);
      toast('Не мога да изтрия рисунката.');
    }
  };
  return element;
}

function confirmed() {
  confirmation.returnValue = 'no';
  confirmation.showModal();
  return new Promise<boolean>((resolve) => {
    confirmation.addEventListener('close', () => resolve(confirmation.returnValue === 'yes'), { once: true });
  });
}

function download() {
  settle();
  const paper = document.createElement('canvas');
  paper.width = canvas.width;
  paper.height = canvas.height;
  const white = paper.getContext('2d')!;
  white.fillStyle = '#fff';
  white.fillRect(0, 0, paper.width, paper.height);
  white.drawImage(committedCanvas, 0, 0);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(toPng(paper));
  link.download = `risunka-${new Date().toLocaleDateString('sv')}.png`; // Swedish dates are YYYY-MM-DD
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  toast('Рисунката е изтеглена.');
}

// ---------- Buttons ----------

let toastTimer = 0;
function toast(message: string) {
  const element = $('#toast');
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3500);
}

const press = (element: Element, pressed: boolean) => element.setAttribute('aria-pressed', String(pressed));

function chooseTool(name: string, emoji = '') {
  settle();
  tool = name;
  stamp = emoji;
  $$('[data-tool]').forEach((item) => press(item, item.dataset.tool === name));
  $$('[data-stamp]').forEach((item) => press(item, name === 'sticker' && item.dataset.stamp === emoji));
  press($('#shapes-button'), name in SHAPES);
  press($('#stickers-button'), name === 'sticker');
  if (name in SHAPES) {
    $('#shapes-button .icon').innerHTML = $(`[data-tool=${name}] .icon`).innerHTML;
    $('#shapes').hidePopover();
  }
  if (name === 'sticker') {
    $('#stickers-button .icon').textContent = emoji;
    $('#stickers').hidePopover();
  }
  if (name === 'select') toast('Огради с пръст това, което искаш да преместиш');
}

function chooseColor(value: string, source: HTMLElement) {
  color = value;
  $$('[data-color], #custom-color').forEach((item) => press(item, item === source));
  const label = customColor.closest('label')!;
  label.classList.toggle('active', source === customColor);
  label.style.setProperty('--c', customColor.value);
}

function chooseSize(source: HTMLElement) {
  size = Number(source.dataset.size);
  $$('[data-size]').forEach((item) => press(item, item === source));
}

/** Whoever picks a colour wants to draw with it. */
function brushForColor() {
  if (['rainbow', 'eraser', 'select', 'sticker'].includes(tool)) chooseTool('brush');
}

let installPrompt: (Event & { prompt(): Promise<unknown> }) | null = null;
const installButton = $('[data-action=install]');
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event as typeof installPrompt;
  installButton.hidden = false;
});
addEventListener('appinstalled', () => { installButton.hidden = true; });

/** Phones only: hides the panels, and the browser's own bars where it allows that. */
function bigPaper(on: boolean) {
  document.body.classList.toggle('big', on);
  press($('[data-action=big]'), on);
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) bigPaper(false); // the phone's Back button brings the panels back
});

const actions: Record<string, () => unknown> = {
  undo, redo, download, duplicate, flip,
  new: newPage,
  big() {
    const on = !document.body.classList.contains('big');
    bigPaper(on);
    if (on) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  },
  gallery: openGallery,
  'close-gallery': () => gallery.close(),
  delete: deleteSelection,
  done: settle,
  install() {
    installPrompt?.prompt();
    installPrompt = null;
    installButton.hidden = true;
  },
};
const HISTORY_BUTTONS = '[data-action=undo], [data-action=redo]';

document.addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLElement>('[data-tool], [data-stamp], [data-color], [data-size], [data-action]');
  if (!button || busy) return;
  const { tool: name, stamp: emoji, color: value, action } = button.dataset;
  if (name) chooseTool(name);
  else if (emoji) chooseTool('sticker', emoji);
  else if (value) {
    chooseColor(value, button);
    brushForColor();
  } else if (button.dataset.size) chooseSize(button);
  else if (action && !(event.detail && button.matches(HISTORY_BUTTONS))) actions[action]?.();
});

// Browsers send no click while another finger or a palm rests on the screen, and undo has to work then
// too. So undo and redo listen for the finger itself; their click counts only from the keyboard (detail 0).
document.addEventListener('pointerup', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>(HISTORY_BUTTONS);
  if (!button || button.disabled || busy || event.button !== 0) return;
  if (button.contains(document.elementFromPoint(event.clientX, event.clientY))) actions[button.dataset.action!]!();
});

for (const type of ['click', 'input']) {
  customColor.addEventListener(type, () => {
    chooseColor(customColor.value, customColor);
    brushForColor();
  });
}

document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || busy || document.querySelector('dialog[open]')) return;
  // `code` is the physical key, so this works with a Bulgarian layout too.
  if (event.code === 'KeyZ') (event.shiftKey ? redo : undo)();
  else if (event.code === 'KeyY') redo();
  else return;
  event.preventDefault();
});

// ---------- Start ----------

document.documentElement.style.touchAction = 'pan-x pan-y'; // no pinch or double-tap zoom
document.addEventListener('wheel', (event) => { if (event.ctrlKey) event.preventDefault(); }, { passive: false });
for (const type of ['contextmenu', 'dragstart']) document.addEventListener(type, (event) => event.preventDefault());

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  settle();
  save();
});
// Android may drop the graphics memory of an app in the background.
canvas.addEventListener('contextrestored', () => {
  restore(page());
  if (floating) drawFloating();
});

const [firstColor] = $$('[data-color]');
chooseColor(firstColor!.dataset.color!, firstColor!);
chooseSize($('[data-size="14"]'));
chooseTool('brush');
blankPage();
new ResizeObserver(resized).observe(stage);

reopenLatest().catch(console.error);
navigator.storage?.persist?.().catch(() => {});
navigator.serviceWorker?.register('sw.js').catch(console.error);
