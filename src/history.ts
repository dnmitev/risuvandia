export interface Patch { image: ImageData; x: number; y: number }

/** Undo/redo as rectangles of pixels that swap places with what is on the page. */
export class History {
  #undo: Patch[] = [];
  #redo: Patch[] = [];
  #swap: (patch: Patch) => Patch;
  #budget: number;

  /** `swap` puts the patch on the page and returns the pixels it replaced. */
  constructor(swap: (patch: Patch) => Patch, budget = 150e6) {
    this.#swap = swap;
    this.#budget = budget;
  }

  get canUndo() { return this.#undo.length > 0; }
  get canRedo() { return this.#redo.length > 0; }

  push(before: Patch) {
    this.#undo.push(before);
    this.#redo = [];
    let bytes = this.#undo.reduce((sum, patch) => sum + patch.image.data.length, 0);
    while (bytes > this.#budget && this.#undo.length > 1) {
      bytes -= this.#undo.shift()!.image.data.length;
    }
  }

  /** Call when the page itself moved under the patches. */
  shift(dx: number, dy: number) {
    for (const patch of [...this.#undo, ...this.#redo]) {
      patch.x += dx;
      patch.y += dy;
    }
  }

  undo() { return this.#move(this.#undo, this.#redo); }
  redo() { return this.#move(this.#redo, this.#undo); }

  #move(from: Patch[], to: Patch[]) {
    const patch = from.pop();
    if (patch) to.push(this.#swap(patch));
    return patch !== undefined;
  }
}
