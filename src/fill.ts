export interface Rect { x: number; y: number; w: number; h: number }
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

const TOLERANCE = 32;
const SOLID = 128; // alpha from which a pixel counts as ink rather than paper
const RING = 2; // how far past the filled area the antialiased edge of a line reaches

/** Flood fills `pixels` in place. Returns the changed area, or null if nothing changed. */
export function fill({ data, width, height }: Pixels, x: number, y: number, color: readonly number[]): Rect | null {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const seed = (y * width + x) * 4;
  const onPaper = data[seed + 3]! < SOLID;
  const old = [data[seed]!, data[seed + 1]!, data[seed + 2]!];
  if (!onPaper && old.every((value, c) => value === color[c])) return null;

  const difference = (i: number) => Math.max(
    Math.abs(data[i]! - old[0]!), Math.abs(data[i + 1]! - old[1]!), Math.abs(data[i + 2]! - old[2]!));
  const matches = (pixel: number) => {
    const i = pixel * 4;
    return onPaper ? data[i + 3]! < SOLID : data[i + 3]! >= SOLID && difference(i) <= TOLERANCE;
  };

  // `queue` ends up holding the area itself, then the rings around it.
  const seen = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let count = 0;
  const visit = (pixel: number) => {
    if (seen[pixel]) return;
    seen[pixel] = 1;
    queue[count++] = pixel;
  };
  visit(y * width + x);
  const outline: number[] = [];
  for (let n = 0; n < count; n++) {
    const pixel = queue[n]!;
    const column = pixel % width;
    let outer = false;
    const spread = (next: number) => {
      if (seen[next]) return;
      if (matches(next)) visit(next);
      else outer = true;
    };
    if (column > 0) spread(pixel - 1);
    if (column < width - 1) spread(pixel + 1);
    if (pixel >= width) spread(pixel - width);
    if (pixel < width * (height - 1)) spread(pixel + width);
    if (outer) outline.push(pixel);
  }
  const area = count;
  let border: Iterable<number> = outline;
  for (let ring = 0; ring < RING; ring++) {
    const start = count;
    for (const pixel of border) {
      const column = pixel % width;
      const row = (pixel - column) / width;
      for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r++) {
        for (let c = Math.max(0, column - 1); c <= Math.min(width - 1, column + 1); c++) visit(r * width + c);
      }
    }
    border = queue.slice(start, count);
  }

  // Edge pixels are a mix of the old colour and the line. Swapping only the old part keeps the line's
  // edge smooth, and refilling again and again does not eat into it.
  const oldShare = (pixel: number) => {
    const i = pixel * 4;
    const column = pixel % width;
    const row = (pixel - column) / width;
    let line = i;
    for (let r = Math.max(0, row - RING); r <= Math.min(height - 1, row + RING); r++) {
      for (let c = Math.max(0, column - RING); c <= Math.min(width - 1, column + RING); c++) {
        const j = (r * width + c) * 4;
        if (data[j + 3]! >= SOLID && difference(j) > difference(line)) line = j;
      }
    }
    if (difference(line) <= TOLERANCE) return 1;
    let dot = 0, length = 0, limit = 1;
    for (let c = 0; c < 3; c++) {
      const from = old[c]!, value = data[i + c]!, step = data[line + c]! - from;
      dot += (value - from) * step;
      length += step * step;
      if (from > 0) limit = Math.min(limit, value / from);
      if (from < 255) limit = Math.min(limit, (255 - value) / (255 - from));
    }
    return Math.max(0, Math.min(limit, 1 - dot / length));
  };
  const shares = new Float32Array(onPaper ? 0 : count - area);
  for (let n = 0; n < shares.length; n++) shares[n] = oldShare(queue[area + n]!);

  let left = width, top = height, right = -1, bottom = -1;
  for (let n = 0; n < count; n++) {
    const pixel = queue[n]!;
    const i = pixel * 4;
    if (onPaper) {
      const alpha = data[i + 3]! / 255;
      if (alpha === 1) continue;
      for (let c = 0; c < 3; c++) data[i + c] = data[i + c]! * alpha + color[c]! * (1 - alpha);
      data[i + 3] = 255;
    } else {
      const share = n < area ? 1 : shares[n - area]!;
      if (share === 0 || data[i + 3] === 0) continue;
      for (let c = 0; c < 3; c++) {
        data[i + c] = n < area ? color[c]! : data[i + c]! + share * (color[c]! - old[c]!);
      }
    }
    const column = pixel % width;
    const row = (pixel - column) / width;
    if (column < left) left = column;
    if (column > right) right = column;
    if (row < top) top = row;
    if (row > bottom) bottom = row;
  }
  return right < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
