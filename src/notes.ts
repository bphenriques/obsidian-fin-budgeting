// Notes as the budget sees them: markdown blocks read into entries and problems, and edits checked before saving.
// The only module that joins the markdown format to the budget's rules, and the one that gives entries their ids.

import { type Entry, REQUIRED, type Written, defaultsOf, headerProblems, isBudgetShaped, sameValue, toRow } from "./budget.ts";
import { type Table, amountText, cellText, insertRow, read, removeRow, setCells } from "./markdown.ts";

export interface BudgetTable extends Table {
  defaults: Written;
}

export interface Note {
  path: string;
  text: string;
  tables: BudgetTable[];
  entries: Entry[];
  problems: string[];
}

const idOf = (path: string, line: number) => `${path}:${line}`;
const lineOf = (entry: Entry) => Number(entry.id.slice(entry.id.lastIndexOf(":") + 1));
const tableOf = (note: Note, entry: Entry) => note.tables.find(t => t.headerLine < lineOf(entry) && lineOf(entry) <= t.end)!;
const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

export const looksLikeId = (id: string) => /^.+:\d+$/.test(id);
export const isBudgetNote = (note: Note) => note.tables.length > 0 || note.problems.length > 0;

export function parseNote(text: string, path: string): Note {
  const parts = read(text, path).map(block => {
    const at = `${path}:${block.line}`;
    if (block.kind === "unmarked") {
      // A lost marker drops a whole table from the totals, and leaving expenses out flatters them.
      return isBudgetShaped(block.header)
        ? { problems: [`${at}: a table with ${REQUIRED.map(capital).join(" and ")} columns has no <!-- fin:budget --> marker, so its rows are not counted`] }
        : {};
    }
    const { defaults, problems: keys } = defaultsOf(block.pairs);
    if (block.kind === "problem") return { problems: [...keys, block.problem].map(p => `${at}: ${p}`) };

    const { table } = block;
    const rows = table.rows.map((row, r) => {
      const where = `${at} row ${r + 1}`;
      if (row.cells.length !== table.header.length) return { problems: [`${where}: ${row.cells.length} cells, header has ${table.header.length}`] };
      const written: Written = { ...defaults, ...Object.fromEntries(table.header.map((h, k): [string, string] => [h, row.cells[k] ?? ""]).filter(([, v]) => v !== "")) };
      const read = toRow(written);
      if ("problems" in read) return { problems: read.problems.map(p => `${written.category ? `${where} '${written.category}'` : where}: ${p}`) };
      return { entry: { ...read.row, id: idOf(path, row.line), note: path, section: table.section } };
    });
    return {
      table: { ...table, defaults },
      problems: [...keys, ...headerProblems(table.header)].map(p => `${at}: ${p}`).concat(rows.flatMap(r => r.problems ?? [])),
      entries: rows.flatMap(r => (r.entry ? [r.entry] : [])),
    };
  });
  return {
    path,
    text,
    tables: parts.flatMap(p => (p.table ? [p.table] : [])),
    entries: parts.flatMap(p => p.entries ?? []),
    problems: parts.flatMap(p => p.problems ?? []),
  };
}

// ---- edits: field name to a value, text in, text out

export type Values = { [field: string]: string | number };   // a number is an amount, written in the table's style

// Refused when a value cannot sit in a cell, or the table has no column for it.
export type Edit = { text: string; id: string } | { unwritable: string } | { missing: string[] };

function cells(table: BudgetTable, values: Values): { cells: { [column: string]: string } } | { unwritable: string } {
  const texts = Object.entries(values).map(([name, value]) => [name, typeof value === "number" ? amountText(value, table, name) : cellText(value)] as const);
  const broken = texts.find(([, text]) => text == null);
  return broken ? { unwritable: broken[0] } : { cells: Object.fromEntries(texts) as { [column: string]: string } };
}

export function setFields(note: Note, entry: Entry, values: Values, text = note.text): Edit {
  const table = tableOf(note, entry);
  const written = cells(table, values);
  if ("unwritable" in written) return written;
  const missing = Object.keys(written.cells).filter(name => !table.header.includes(name));
  if (missing.length) return { missing };
  return { text: setCells(text, table, lineOf(entry), written.cells), id: entry.id };
}

// A value the table has no column for is fine when it is that table's marker default anyway.
export function addRow(note: Note, table: BudgetTable, values: Values): Edit {
  const written = cells(table, values);
  if ("unwritable" in written) return written;
  const { cells: texts } = written;
  const missing = Object.keys(texts).filter(name => texts[name] && !table.header.includes(name) && !sameValue(name, texts[name], table.defaults[name]));
  if (missing.length) return { missing };
  return { text: insertRow(note.text, table, texts), id: idOf(note.path, table.end + 1) };
}

export const removeEntry = (note: Note, entry: Entry) => removeRow(note.text, lineOf(entry));

// Problems the change creates, compared without their line numbers, which an added or removed row shifts.
export function newProblems(before: string[], after: string[]): string[] {
  const where = (e: string) => e.replace(/^(.*?):\d+(?: row \d+)?/, "$1");
  const pool = before.map(where);
  return after.filter(e => {
    const k = pool.indexOf(where(e));
    if (k >= 0) pool.splice(k, 1);
    return k < 0;
  });
}
