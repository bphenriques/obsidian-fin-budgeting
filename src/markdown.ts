// How a budget lives in a note: a `<!-- fin:budget key=value -->` marker above a markdown table, under a heading.
// Reading turns text into blocks; editing turns text into text. Nothing here knows what the columns mean.

export interface Table {
  section: string;   // the heading above it, " (2)" for a second table under it, or the note's name above any heading
  header: string[];  // lower case
  headerLine: number;   // 1-based, as are all line numbers here
  end: number;          // the last row
  rows: { line: number; cells: string[] }[];
}

export type Block =
  | { kind: "table"; line: number; pairs: [string, string][]; table: Table }
  | { kind: "problem"; line: number; pairs: [string, string][]; problem: string }
  | { kind: "unmarked"; line: number; header: string[] };

const MARKER = /^\s*<!--\s*fin:budget((?:\s+\S+=\S+)*)\s*-->\s*$/i;
const ANY_MARKER = /^\s*<!--.*fin:budget/i;
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s/;

export const noteName = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/, "");
const isRow = (line: string | undefined) => line?.trim().startsWith("|") ?? false;
const above = (lines: string[], i: number) => lines.slice(0, i).reverse().find(l => l.trim() !== "");

// A cell's raw span between its pipes, so an edit can rewrite one cell and keep the row's alignment.
export interface Cell {
  start: number;
  end: number;
  text: string;
}

export function cellSpans(line: string): Cell[] {
  const bounds: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && line[i + 1] === "|") i++;
    else if (line[i] === "|") bounds.push(i);
  }
  const first = line.search(/\S/);
  const last = line.trimEnd().length - 1;
  if (bounds[0] !== first) bounds.unshift(first - 1);
  if (bounds[bounds.length - 1] !== last) bounds.push(last + 1);
  return bounds.slice(1).map((end, k) => {
    const start = bounds[k] + 1;
    return { start, end, text: line.slice(start, end).trim().replaceAll("\\|", "|").replaceAll("**", "") };
  });
}

const cells = (line: string) => cellSpans(line).map(c => c.text);

export function read(text: string, note: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  const seen = new Map<string, number>();
  let heading = noteName(note);
  let fenced = false;

  lines.forEach((line, i) => {
    // A marker in a code block is an example, not a table.
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) return;
    if (HEADING.test(line)) heading = line.replace(/^#+\s*/, "").trim();
    const marker = MARKER.exec(line);
    if (!marker) {
      if (ANY_MARKER.test(line)) {
        blocks.push({ kind: "problem", line: i + 1, pairs: [], problem: "malformed marker, expected <!-- fin:budget key=value ... -->" });
      } else if (isRow(line) && !isRow(lines[i - 1]) && DELIMITER.test(lines[i + 1] ?? "") && !ANY_MARKER.test(above(lines, i) ?? "")) {
        blocks.push({ kind: "unmarked", line: i + 1, header: cells(line).map(h => h.toLowerCase()) });
      }
      return;
    }

    const pairs = marker[1].trim().split(/\s+/).filter(Boolean).map(kv => kv.split("=", 2) as [string, string]);
    const start = lines.findIndex((l, k) => k > i && l.trim() !== "");
    const end = start < 0 ? -1 : lines.findIndex((l, k) => k >= start && !isRow(l));
    const table = start < 0 ? [] : lines.slice(start, end < 0 ? lines.length : end);
    const problem = table.length < 2 ? "marker is not followed by a table"
      : !DELIMITER.test(table[1]) ? "the table's second line must be the | --- | delimiter row" : "";
    if (problem) {
      blocks.push({ kind: "problem", line: i + 1, pairs, problem });
      return;
    }
    const nth = (seen.get(heading) ?? 0) + 1;
    seen.set(heading, nth);
    blocks.push({
      kind: "table", line: i + 1, pairs,
      table: {
        section: nth > 1 ? `${heading} (${nth})` : heading,
        header: cells(table[0]).map(h => h.toLowerCase()),
        headerLine: start + 1,
        end: start + table.length,
        rows: table.slice(2).map((row, r) => ({ line: start + 3 + r, cells: cells(row) })),
      },
    });
  });
  return blocks;
}

// A value that fits in a cell: no line breaks, pipes escaped. Null when it cannot.
export const cellText = (raw: string) => (/[\r\n]/.test(raw) ? null : raw.trim().replaceAll("|", "\\|"));

// In the table's own style: decimal commas when its amounts already use them.
export function amountText(n: number, table: Table, column: string): string {
  const k = table.header.indexOf(column);
  const comma = table.rows.some(r => /,\d{1,2}$/.test(r.cells[k] ?? ""));
  const text = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return comma ? text.replace(".", ",") : text;
}

// Pads a value into a cell's existing width so the table stays aligned; overflow just breaks alignment.
function fit(value: string, width: number, right: boolean): string {
  if (value.length + 2 > width) return ` ${value} `;
  return right ? `${" ".repeat(width - value.length - 1)}${value} ` : ` ${value}${" ".repeat(width - value.length - 1)}`;
}

const rightAligned = (delimiter: Cell | undefined) => delimiter?.text.endsWith(":") ?? false;

export function setCells(text: string, table: Table, line: number, values: { [column: string]: string }): string {
  const lines = text.split("\n");
  const delimiter = cellSpans(lines[table.headerLine]);
  for (const [column, value] of Object.entries(values)) {
    const k = table.header.indexOf(column);
    const row = lines[line - 1];
    const cell = cellSpans(row)[k];
    lines[line - 1] = row.slice(0, cell.start) + fit(value, cell.end - cell.start, rightAligned(delimiter[k])) + row.slice(cell.end);
  }
  return lines.join("\n");
}

// Appended as the table's last row, which is line `table.end + 1`.
export function insertRow(text: string, table: Table, values: { [column: string]: string }): string {
  const lines = text.split("\n");
  const delimiter = cellSpans(lines[table.headerLine]);
  const row = table.header.map((h, k) => fit(values[h] ?? "", delimiter[k] ? delimiter[k].end - delimiter[k].start : 0, rightAligned(delimiter[k])));
  const eol = lines[table.end - 1].endsWith("\r") ? "\r" : "";
  return [...lines.slice(0, table.end), `|${row.join("|")}|${eol}`, ...lines.slice(table.end)].join("\n");
}

export const removeRow = (text: string, line: number) => text.split("\n").filter((_, k) => k !== line - 1).join("\n");

// The span of `column`'s cell under the cursor, in a data row of a marked table.
export function cellAt(lineAt: (n: number) => string, line: number, ch: number, column: string): { start: number; end: number } | null {
  const text = lineAt(line);
  if (!isRow(text)) return null;
  let top = line;
  while (top > 0 && isRow(lineAt(top - 1))) top--;
  if (line < top + 2) return null;   // the header and delimiter rows
  let k = top - 1;
  while (k >= 0 && lineAt(k).trim() === "") k--;
  if (k < 0 || !ANY_MARKER.test(lineAt(k))) return null;
  const cell = cellSpans(text)[cellSpans(lineAt(top)).findIndex(c => c.text.toLowerCase() === column)];
  return cell && ch >= cell.start && ch <= cell.end ? { start: cell.start, end: cell.end } : null;
}
