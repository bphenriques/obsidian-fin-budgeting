import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse, parseAmount, summarize } from "./core.ts";

const close = (actual: number, expected: number, label: string) =>
  assert.ok(Math.abs(actual - expected) < 0.005, `${label}: expected ${expected}, got ${actual}`);

const fixture = parse(readFileSync(new URL("../fixtures/budget.md", import.meta.url), "utf8"), "budget.md");

const table = (amount: string | number, marker = "type=expense frequency=monthly") =>
  `<!-- fin:budget ${marker} -->\n\n| Category | Description | Amount |\n| --- | --- | --- |\n| X | X | ${amount} |\n`;

const errorsOf = (md: string) => parse(md, "t.md").errors;

test("fixture parses without errors", () => {
  assert.deepEqual(fixture.errors, []);
  assert.equal(fixture.tables.length, 5);
});

test("monthly totals", () => {
  const s = summarize(fixture.entries);
  close(s.income, 1050, "income");                 // 1000 + 600/12
  close(s.expense, 465, "expense");                // 250 + 7.5 + 200 + 7.5
  close(s.shared, 257.5, "shared");                // (500 + 45/3) * 0.5
  close(s.personal, 207.5, "personal");            // 200 + 90/12
  close(s.savings, 170, "savings");                // 100 + 600/12 + 40*0.5
  close(s.unallocated, 415, "unallocated");        // 1050 - 465 - 170
  close(s.sharedTransfer, 277.5, "sharedTransfer"); // 257.5 + 20
});

test("yearly totals are twelve months", () => {
  const s = summarize(fixture.entries, 12);
  close(s.income, 12600, "income");
  close(s.expense, 5580, "expense");
  close(s.savings, 2040, "savings");
});

test("groups by parent category, children as items", () => {
  const s = summarize(fixture.entries);
  const home = s.expenses.find(g => g.name === "Home");
  assert.ok(home);
  close(home.amount, 257.5, "Home");
  assert.deepEqual(home.items.map(i => i.name), ["Rent", "Utility"]);
  const emergency = s.savingsGroups.find(g => g.name === "Emergency");
  assert.ok(emergency);
  assert.deepEqual(emergency.items.map(i => i.name), ["", "Joint"]); // 600/12 direct, then 40*0.5
});

test("a parent may have direct entries and children", () => {
  const md = `<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Amount |\n| --- | --- |\n| Health | 10 |\n| Health > Dentist | 5 |\n`;
  const { entries, errors } = parse(md, "t.md");
  assert.deepEqual(errors, []);
  close(summarize(entries).expenses[0].amount, 15, "Health");
});

test("amount formats", () => {
  const cases: [string, number][] = [
    ["1234.5", 1234.5], ["1234,5", 1234.5], ["1.234,56", 1234.56], ["1,234.56", 1234.56],
    ["1 234", 1234], ["1,234,567", 1234567], ["-20", -20], ["45€", 45], ["$12", 12], ["0", 0], ["0.480", 0.48],
  ];
  for (const [raw, expected] of cases) close(parseAmount(raw), expected, raw);
  for (const raw of ["1.234", "1,234", "1.2.3", "1,234,56", "12abc", "5.", ""]) {
    assert.ok(Number.isNaN(parseAmount(raw)), `${raw} should be rejected`);
  }
});

test("escaped pipe stays inside the cell", () => {
  const md = `<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Description | Amount |\n| --- | --- | --- |\n| X | A \\| B | 10 |\n`;
  const { entries, errors } = parse(md, "t.md");
  assert.deepEqual(errors, []);
  assert.equal(entries[0].description, "A | B");
});

test("a split of 1 still counts as shared", () => {
  const s = summarize(parse(table(100, "type=expense frequency=monthly split=1"), "t.md").entries);
  close(s.shared, 100, "shared");
  close(s.personal, 0, "personal");
});

const invalid: [string, string, string][] = [
  ["ambiguous amount", table("1.234"), "invalid or ambiguous amount"],
  ["missing type", table(1, "frequency=monthly"), "type must be"],
  ["missing frequency", table(1, "type=expense"), "frequency must be"],
  ["split out of range", table(1, "type=expense frequency=monthly split=2"), "split must be between 0 and 1"],
  ["split on income", table(1, "type=income frequency=monthly split=0.5"), "split does not apply to income"],
  ["unknown marker key", table(1, "type=expense frequency=monthly split-joint=0.5"), "unknown marker key 'split-joint'"],
  ["near-miss split column", `<!-- fin:budget type=expense frequency=monthly -->\n| Category | Amount | Split Joint |\n| - | - | - |\n| X | 1 | 0.5 |\n`, "unknown column 'split joint'"],
  ["misspelt marker", "<!-- fin:budgets type=expense frequency=monthly -->\n| Category | Amount |\n| - | - |\n| X | 1 |\n", "malformed marker"],
  ["spaced marker key", "<!-- fin:budget type = expense -->\n| Category | Amount |\n| - | - |\n| X | 1 |\n", "malformed marker"],
  ["missing delimiter row", "<!-- fin:budget type=expense frequency=monthly -->\n| Category | Amount |\n| X | 1 |\n| Y | 2 |\n", "delimiter row"],
  ["near-miss frequency column", `<!-- fin:budget type=expense frequency=monthly -->\n| Category | Amount | Freq |\n| - | - | - |\n| X | 1 | yearly |\n`, "unknown column 'freq', use 'frequency'"],
  ["near-miss type column", `<!-- fin:budget frequency=monthly -->\n| Category | Amount | Types |\n| - | - | - |\n| X | 1 | expense |\n`, "unknown column 'types', use 'type'"],
  ["cell count", `<!-- fin:budget type=expense frequency=monthly -->\n| Category | Amount |\n| - | - |\n| X | 1 | extra |\n`, "3 cells, header has 2"],
  ["no table", "<!-- fin:budget type=expense -->\n\ntext\n", "not followed by a table"],
];

for (const [name, md, expected] of invalid) {
  test(`rejects ${name}`, () => {
    const errors = errorsOf(md);
    assert.ok(errors.some(e => e.includes(expected)), `expected '${expected}' in ${JSON.stringify(errors)}`);
  });
}
