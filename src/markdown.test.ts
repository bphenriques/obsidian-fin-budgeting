import assert from "node:assert/strict";
import { test } from "node:test";
import { type Table, amountText, cellAt, cellSpans, cellText, insertRow, read, removeRow, setCells } from "./markdown.ts";

const marked = (rows: string, marker = "type=expense") => `<!-- fin:budget ${marker} -->\n\n| Category | Amount |\n| --- | ---: |\n${rows}`;
// A table as [kind, marker line, marker pairs, section, header line, last line, [row line, cells][]].
const summary = (text: string, note = "notes/home.md") => read(text, note).map(b =>
  b.kind === "table" ? [b.kind, b.line, b.pairs, b.table.section, b.table.headerLine, b.table.end, b.table.rows.map(r => [r.line, r.cells])]
    : b.kind === "problem" ? [b.kind, b.line, b.problem] : [b.kind, b.line, b.header]);

const expense = [["type", "expense"]];

const READS: [string, string, unknown[]][] = [
  ["a table takes the note's name above any heading", marked("| A | 1 |\n"), [["table", 1, expense, "home", 3, 5, [[5, ["A", "1"]]]]]],
  ["a table takes the heading above it, numbered when repeated", `## Fixed\n${marked("| A | 1 |\n")}\n${marked("| B | 2 |\n")}`,
    [["table", 2, expense, "Fixed", 4, 6, [[6, ["A", "1"]]]], ["table", 8, expense, "Fixed (2)", 10, 12, [[12, ["B", "2"]]]]]],
  ["a marker value ends at a second '='", "<!-- fin:budget type=expense a=b=c -->\n| X |\n| - |\n", [["table", 1, [...expense, ["a", "b"]], "home", 2, 3, []]]],
  ["a marker in a code block is an example", "```markdown\n" + marked("| A | 1 |\n") + "```\n", []],
  ["a misspelt marker", "<!-- fin:budgets type=expense -->\n", [["problem", 1, "malformed marker, expected <!-- fin:budget key=value ... -->"]]],
  ["a marker without a table", "<!-- fin:budget type=expense -->\n\ntext\n", [["problem", 1, "marker is not followed by a table"]]],
  ["a table without a delimiter row", "<!-- fin:budget type=expense -->\n| A |\n| B |\n", [["problem", 1, "the table's second line must be the | --- | delimiter row"]]],
  ["a table without a marker", "## Lost\n| Category | Amount |\n| --- | --- |\n| Z | 9 |\n", [["unmarked", 2, ["category", "amount"]]]],
  ["escaped pipes stay in their cell, bold is dropped", marked("| A \\| B | **1** |\n"), [["table", 1, expense, "home", 3, 5, [[5, ["A | B", "1"]]]]]],
];

for (const [name, text, expected] of READS) {
  test(`read: ${name}`, () => assert.deepEqual(summary(text), expected));
}

const text = marked("| Rent | 500 |\n| Fuel | 60 |\n");
const tableOf = (t: string) => (read(t, "n.md")[0] as { table: Table }).table;
const table = tableOf(text);

const EDITS: [string, string, string][] = [
  ["a right-aligned cell keeps its width", setCells(text, table, 5, { amount: "612.5" }), "| Rent | 612.5 |"],
  ["a left-aligned cell keeps its width", setCells(text, table, 6, { category: "Gas" }), "| Gas  | 60 |"],
  ["a value wider than its cell overflows", setCells(text, table, 5, { category: "Electricity" }), "| Electricity | 500 |"],
  ["a new row lines up with the delimiter", insertRow(text, table, { category: "Gym", amount: "35" }), "| Gym |   35 |"],
  ["a new row keeps CRLF line endings", insertRow(text.replaceAll("\n", "\r\n"), tableOf(text.replaceAll("\n", "\r\n")), { category: "Gym" }), "| Gym |      |\r"],
];

for (const [name, after, line] of EDITS) {
  test(`edit: ${name}`, () => assert.ok(after.split("\n").includes(line), `no '${line}' in\n${after}`));
}

test("edit: a removed row leaves the rest", () => assert.deepEqual(removeRow(text, 5).split("\n").slice(4), ["| Fuel | 60 |", ""]));

const AMOUNT_TEXTS: [string, number, string][] = [
  ["| A | 1 |", 2.5, "2.50"], ["| A | 1,50 |", 2.5, "2,50"], ["| A | 1 |", 3, "3"],
];

for (const [rows, n, expected] of AMOUNT_TEXTS) {
  test(`amount ${n} in a table holding '${rows}' is written '${expected}'`, () => assert.equal(amountText(n, tableOf(marked(rows)), "amount"), expected));
}

const lines = marked("| Rent | 500 |").split("\n");
const CELLS: [string, number, number, object | null][] = [
  ["inside the Category cell", 4, 3, { start: 1, end: 7 }],
  ["inside another column", 4, 9, null],
  ["on the header row", 2, 3, null],
  ["above the table", 0, 3, null],
];

for (const [name, line, ch, expected] of CELLS) {
  test(`cell at: ${name}`, () => assert.deepEqual(cellAt(n => lines[n] ?? "", line, ch, "category"), expected));
}

test("cell spans mark each cell between its pipes", () => {
  assert.deepEqual(cellSpans("| a | b \\| c |").map(c => c.text), ["a", "b | c"]);
});

const CELL_TEXTS: [string, string | null][] = [[" Rent ", "Rent"], ["A | B", "A \\| B"], ["a\nb", null], ["a\r\nb", null]];

for (const [raw, expected] of CELL_TEXTS) {
  test(`cell text for ${JSON.stringify(raw)} is ${JSON.stringify(expected)}`, () => assert.equal(cellText(raw), expected));
}
