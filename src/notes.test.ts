import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Edit, addRow, isBudgetNote, looksLikeId, newProblems, parseNote, removeEntry, setFields } from "./notes.ts";

const fixture = parseNote(readFileSync(new URL("../fixtures/budget.md", import.meta.url), "utf8"), "budget.md");
const table = (rows: string, marker = "type=expense frequency=monthly") => `<!-- fin:budget ${marker} -->\n\n| Category | Amount |\n| --- | --- |\n${rows}`;
const problems = (text: string) => parseNote(text, "t.md").problems;

test("the fixture reads without problems", () => {
  assert.deepEqual(fixture.problems, []);
  assert.deepEqual(fixture.tables.map(t => t.section), ["Income", "Shared expenses", "Personal expenses", "Yearly", "Savings, with a per-row Type column"]);
});

test("entries carry an id, their note and section, and the marker's defaults", () => {
  const { id, note, section, kind, frequency, split } = fixture.entries.find(e => e.category === "Home > Rent")!;
  assert.deepEqual({ id, note, section, kind, frequency, split }, { id: "budget.md:18", note: "budget.md", section: "Shared expenses", kind: "expense", frequency: "monthly", split: 0.5 });
});

const IDS: [string, boolean][] = [["budget.md:18", true], ["notes/a b.md:3", true], ["budget.md", false], ["18", false], ["", false]];

for (const [id, expected] of IDS) {
  test(`'${id}' ${expected ? "looks" : "does not look"} like an id`, () => assert.equal(looksLikeId(id), expected));
}

const PROBLEMS: [string, string, string[]][] = [
  ["a row with a problem names its row and category", table("| X | 1.234 |\n"), ["t.md:1 row 1 'X': invalid or ambiguous amount '1.234'"]],
  ["a row with the wrong number of cells", table("| X | 1 | extra |\n"), ["t.md:1 row 1: 3 cells, header has 2"]],
  ["marker key problems come before the table's", table("| X | 1 |\n", "type=expense frequency=monthly split-joint=0.5"),
    ["t.md:1: unknown marker key 'split-joint' (expected type, frequency or split)"]],
  ["a marker without a table", "<!-- fin:budget type=expense -->\n\ntext\n", ["t.md:1: marker is not followed by a table"]],
  ["a budget-shaped table without a marker", "| Category | Amount |\n| --- | --- |\n| X | 1 |\n",
    ["t.md:1: a table with Category and Amount columns has no <!-- fin:budget --> marker, so its rows are not counted"]],
  ["any other table without a marker", "| Name | Amount |\n| --- | --- |\n| X | 1 |\n", []],
  ["header problems name the marker's line", "\n" + table("| X | 1 |\n").replace("| Amount |", "| Amount | Freq |").replace("| --- |\n", "| --- | --- |\n").replace("| 1 |", "| 1 | yearly |"),
    ["t.md:2: unknown column 'freq', use 'frequency'"]],
  ["a misspelt marker is reported once", "<!-- fin:budgets type=expense -->\n| Category | Amount |\n| --- | --- |\n", ["t.md:1: malformed marker, expected <!-- fin:budget key=value ... -->"]],
];

for (const [name, text, expected] of PROBLEMS) {
  test(`problems: ${name}`, () => assert.deepEqual(problems(text), expected));
}

const NEW_PROBLEMS: [string, string[], string[], string[]][] = [
  ["the same problem on a shifted line is not new", ["n.md:3 row 2: x"], ["n.md:3 row 3: x"], []],
  ["a second copy of a problem is new", ["n.md:3: x"], ["n.md:3: x", "n.md:9: x"], ["n.md:9: x"]],
];

for (const [name, before, after, expected] of NEW_PROBLEMS) {
  test(`new problems: ${name}`, () => assert.deepEqual(newProblems(before, after), expected));
}

test("a note with neither tables nor problems is not a budget note", () => {
  assert.deepEqual([parseNote("# Plain\n", "a.md"), parseNote(table("| X | 1 |\n"), "b.md"), parseNote("<!-- fin:budget -->\n", "c.md")].map(isBudgetNote), [false, true, true]);
});

const note = parseNote(table("| Rent | 500 |\n| Fuel | 1,50 |\n", "type=expense frequency=monthly split=0.5"), "n.md");
const [rent] = note.entries;
const [only] = note.tables;
// Each edit, and the line it should leave (1-based) or the refusal it should give.
const EDITS: [string, Edit, [number, string] | object][] = [
  ["an amount is written in the table's style", setFields(note, rent, { amount: 612.5 }), [5, "| Rent | 612,50 |"]],
  ["a pipe is escaped", setFields(note, rent, { category: "A | B" }), [5, "| A \\| B | 500 |"]],
  ["a line break is refused", setFields(note, rent, { category: "a\nb" }), { unwritable: "category" }],
  ["a field the table has no column for is refused", setFields(note, rent, { description: "x" }), { missing: ["description"] }],
  ["a new row goes after the last", addRow(note, only, { category: "Gym", amount: 35 }), [7, "| Gym | 35  |"]],
  ["a new row may repeat the marker's default without a column", addRow(note, only, { category: "Gym", amount: 35, type: "Expense", split: "0,50" }), [7, "| Gym | 35  |"]],
  ["a new row with a different value needs the column", addRow(note, only, { category: "Gym", amount: 35, split: "1" }), { missing: ["split"] }],
];

for (const [name, edit, expected] of EDITS) {
  test(`edit: ${name}`, () => {
    if (!Array.isArray(expected)) return assert.deepEqual(edit, expected);
    assert.ok("text" in edit, JSON.stringify(edit));
    assert.equal(edit.text.split("\n")[expected[0] - 1], expected[1]);
  });
}

test("edit: a new row's id is its line", () => assert.equal((addRow(note, only, { category: "Gym", amount: 35 }) as { id: string }).id, "n.md:7"));
test("edit: removing an entry drops its line", () => assert.deepEqual(removeEntry(note, rent).split("\n").slice(4), ["| Fuel | 1,50 |", ""]));
