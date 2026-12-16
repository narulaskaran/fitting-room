import { columnKey, looksLikeSize, normalizeChart, parseMeasure } from '../shared/sizing.js';
import type { NormalizedChart } from '../shared/types.js';
import type { HtmlTable } from './product.js';

// Turn a size table (sizes in rows or columns) into a chart for normalizeChart.
export function tableToChart(t: HtmlTable): NormalizedChart | null {
  let rows = t.rows;
  if (rows.length < 3) return null;
  // Some tables repeat the title inside the first row.
  while (rows.length > 2 && rows[0].length === 1) rows = rows.slice(1);
  const header = rows[0];
  const measureCount = (cells: string[]): number => cells.filter((c) => columnKey(c)).length;
  const sizeCount = (cells: string[]): number => cells.filter((c) => c && looksLikeSize(c)).length;
  let grid = rows;
  if (measureCount(rows.map((r) => r[0] || '')) > measureCount(header) && sizeCount(header.slice(1)) >= 2) {
    // Transposed: first column lists measurements, header lists sizes.
    grid = header.map((_, j) => rows.map((r) => r[j] ?? ''));
  }
  const head = grid[0];
  if (measureCount(head.slice(1)) < 1) return null;
  const body = grid
    .slice(1)
    .filter((r) => r[0] && looksLikeSize(r[0]) && r.slice(1).some((c) => parseMeasure(c)));
  if (body.length < 2) return null;
  const title =
    t.context.match(
      /(garment|body|product)[^.\n]{0,40}(chart|guide|measurements?)|size (chart|guide)[^.\n]{0,30}/i,
    )?.[0] || t.context.slice(-60);
  return normalizeChart({
    title: (head[0] && !/^size/i.test(head[0]) ? head[0] + ' ' : '') + title,
    columns: head.slice(1),
    rows: body.map((r) => ({ size: r[0], values: r.slice(1) })),
  });
}

// Plain text tables, e.g. pasted from a size guide.
export function textCharts(text: string): NormalizedChart[] {
  const lines = String(text)
    .split(/\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: NormalizedChart[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = lines[i].split(/\t|\s{2,}|\s*\|\s*/).filter(Boolean);
    if (
      cells.length < 2 ||
      cells.filter((c) => columnKey(c)).length < 1 ||
      !/size/i.test(cells[0] + (lines[i - 1] || ''))
    ) {
      continue;
    }
    const rows: string[][] = [];
    let j = i + 1;
    // Markdown tables have an alignment row between the header and data.
    if (/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/.test(lines[j] || '')) j++;
    for (; j < lines.length; j++) {
      const r = lines[j].split(/\t|\s{2,}|\s*\|\s*|\s+(?=\d)/).filter(Boolean);
      if (!looksLikeSize(r[0] || '')) break;
      rows.push(r);
    }
    if (rows.length >= 2) {
      const head = /size/i.test(cells[0]) ? cells : ['Size', ...cells];
      const chart = normalizeChart({
        title: lines[i - 1] || '',
        columns: head.slice(1),
        rows: rows.map((r) => ({ size: r[0], values: r.slice(1) })),
      });
      if (chart) out.push(chart);
      i = j - 1;
    }
  }
  return out;
}
