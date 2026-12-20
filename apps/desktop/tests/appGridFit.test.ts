import { describe, expect, it } from 'vitest';
import { fitLayouts } from '@/components/app/gridGeometry';

const item = (id: string, x: number, y: number, w: number, h: number) => ({
  id,
  layout: { x, y, w, h },
});
const fit = (rows: Record<string, number>) => (i: { id: string }) => rows[i.id];

describe('fitLayouts', () => {
  it('leaves the grid alone when nothing is measured or nothing changes', () => {
    const items = [item('alert', 0, 0, 12, 7), item('table', 0, 7, 12, 30)];
    expect(fitLayouts(items, fit({}))).toBe(items);
    expect(fitLayouts(items, fit({ alert: 7 }))).toBe(items);
  });

  it('grows a cell and pushes what sits below it down', () => {
    const items = [item('alert', 0, 0, 12, 7), item('table', 0, 7, 12, 30)];
    const placed = fitLayouts(items, fit({ alert: 11 }));
    expect(placed[0].layout).toEqual({ x: 0, y: 0, w: 12, h: 11 });
    expect(placed[1].layout).toEqual({ x: 0, y: 11, w: 12, h: 30 });
  });

  it('shrinks a cell and moves what sits below it up', () => {
    const items = [item('alert', 0, 0, 12, 11), item('table', 0, 11, 12, 30)];
    const placed = fitLayouts(items, fit({ alert: 5 }));
    expect(placed[0].layout).toEqual({ x: 0, y: 0, w: 12, h: 5 });
    expect(placed[1].layout).toEqual({ x: 0, y: 5, w: 12, h: 30 });
  });

  it('keeps rows a neighbour still covers when shrinking', () => {
    // A KPI beside the text reaches down to row 8: only rows 8–9 close.
    const items = [item('text', 0, 0, 6, 10), item('kpi', 6, 0, 6, 8), item('table', 0, 10, 12, 30)];
    const placed = fitLayouts(items, fit({ text: 4 }));
    expect(placed[0].layout.h).toBe(4);
    expect(placed[1]).toBe(items[1]);
    expect(placed[2].layout.y).toBe(8);
  });

  it('does not move a neighbour that starts beside the growing cell', () => {
    const items = [item('text', 0, 0, 6, 6), item('kpi', 6, 2, 6, 8), item('table', 0, 10, 12, 30)];
    const placed = fitLayouts(items, fit({ text: 9 }));
    expect(placed[1]).toBe(items[1]);
    expect(placed[2].layout.y).toBe(13);
  });

  it('fits several cells, each moving only what is below it', () => {
    const items = [
      item('intro', 0, 0, 12, 5),
      item('note', 0, 5, 12, 5),
      item('table', 0, 10, 12, 30),
    ];
    const placed = fitLayouts(items, fit({ intro: 8, note: 3 }));
    expect(placed.map((i) => [i.layout.y, i.layout.h])).toEqual([
      [0, 8],
      [8, 3],
      [11, 30],
    ]);
  });
});
