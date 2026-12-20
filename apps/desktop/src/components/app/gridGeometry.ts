// Shared by the gridstack grid (AppGrid) and the plain one list items use (StaticGrid),
// so a card sits in the same place in both.

/**
 * Gap between cards: each card is inset this much inside its cell. Gridstack also
 * leaves it around the grid's outer edge; the page grid of a running app cancels that
 * (app-grid--flush) so cards line up with the header.
 */
export const GRID_MARGIN = 8;

interface Layout {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The shortest a `fill` item gets when the area is shorter than its saved height (200px). */
export const FILL_MIN_ROWS = 20;

/**
 * Items as laid out when `rows` rows fit the area around the grid (null: not measured).
 * A `fill` item with nothing below it in its columns ends on the last of those rows, or
 * on the lowest row of the other items when that is further down (the page is taller
 * than the window). So it also shrinks when its saved height doesn't fit, down to
 * FILL_MIN_ROWS (or its saved height, when that is smaller). Not measured (a dialog),
 * it only grows to the grid's lowest row.
 */
export function fillLayouts<T extends { layout: Layout; fill?: boolean }>(
  items: T[],
  rows: number | null
): T[] {
  if (!items.some((i) => i.fill)) return items;
  const clear = (item: T) => {
    const { x, y, w, h } = item.layout;
    return !items.some(
      (o) => o !== item && o.layout.y >= y + h && o.layout.x < x + w && x < o.layout.x + o.layout.w
    );
  };
  const stretch = new Set(items.filter((i) => i.fill && clear(i)));
  if (!stretch.size) return items;
  const lowest = (list: T[]) => Math.max(0, ...list.map((i) => i.layout.y + i.layout.h));
  const bottom =
    rows === null ? lowest(items) : Math.max(rows, lowest(items.filter((i) => !stretch.has(i))));
  return items.map((i) => {
    if (!stretch.has(i)) return i;
    const { y, h } = i.layout;
    const min = rows === null ? h : Math.min(h, FILL_MIN_ROWS);
    const next = Math.max(bottom - y, min);
    return next === h ? i : { ...i, layout: { ...i.layout, h: next } };
  });
}
