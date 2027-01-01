import type { Rect } from './fill.ts';

export const PAGE_SIDE = 1400;
// ponytail: a full-height drawing on a very wide phone stops growing here and keeps some desk at the sides.
// Every pixel is paid for in memory, fills and saves.
const MAX_PIXELS = 6e6;

/** Size of an empty page for a `width`×`height` screen area. */
export function freshSize(width: number, height: number) {
  const scale = PAGE_SIDE / Math.max(width, height);
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}

/**
 * The page that fills a `width`×`height` screen area and still holds everything in `used`, in the
 * coordinates of the current page. It stays centred on `anchor`, so turning back gives the same page.
 */
export function reframe(anchor: Rect, used: Rect | null, width: number, height: number): Rect {
  let { w, h } = freshSize(width, height);
  const need = used ?? { x: anchor.x + anchor.w / 2, y: anchor.y + anchor.h / 2, w: 0, h: 0 };
  const grow = Math.max(1, need.w / w, need.h / h);
  w = Math.ceil(w * grow);
  h = Math.ceil(h * grow);
  if (w * h > MAX_PIXELS) {
    if (width > height) w = Math.max(need.w, Math.floor(MAX_PIXELS / h));
    else h = Math.max(need.h, Math.floor(MAX_PIXELS / w));
  }
  const slide = (from: number, length: number, needFrom: number, needLength: number, size: number) =>
    Math.round(Math.max(needFrom + needLength - size, Math.min(needFrom, from + (length - size) / 2)));
  return {
    x: slide(anchor.x, anchor.w, need.x, need.w, w),
    y: slide(anchor.y, anchor.h, need.y, need.h, h),
    w, h,
  };
}
