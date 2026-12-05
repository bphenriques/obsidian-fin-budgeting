import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry, Frequency, Kind } from "./budget.ts";
import { type Summary, byCategory, bySection, summarize, variants } from "./report.ts";

// The same rows as fixtures/budget.md, as plain entries: these tests know nothing of the note format.
const ROWS: [Kind, string, number, Frequency, number | null, string][] = [
  ["income", "Salary", 1000, "monthly", null, "Income"],
  ["income", "Bonus", 600, "yearly", null, "Income"],
  ["expense", "Home > Rent", 500, "monthly", 0.5, "Shared"],
  ["expense", "Home > Utility", 45, "quarterly", 0.5, "Shared"],
  ["expense", "Groceries", 200, "monthly", null, "Personal"],
  ["expense", "Insurance", 90, "yearly", null, "Yearly"],
  ["savings", "Invest", 100, "monthly", null, "Savings"],
  ["savings", "Emergency", 600, "yearly", null, "Savings"],
  ["savings", "Emergency > Joint", 40, "monthly", 0.5, "Savings"],
];

const entries: Entry[] = ROWS.map(([kind, category, amount, frequency, split, section], i) =>
  ({ kind, category, description: "", amount, frequency, split, section, note: "n.md", id: String(i) }));

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.005, `expected ${expected}, got ${actual}`);

const TOTALS: [keyof Summary, number, number, string][] = [
  ["income", 1, 1050, "1000 + 600/12"],
  ["expense", 1, 465, "250 + 7.5 + 200 + 7.5"],
  ["shared", 1, 257.5, "(500 + 45/3) * 0.5"],
  ["personal", 1, 207.5, "200 + 90/12"],
  ["savings", 1, 170, "100 + 600/12 + 40 * 0.5"],
  ["unallocated", 1, 415, "1050 - 465 - 170"],
  ["sharedTransfer", 1, 277.5, "257.5 + 20"],
  ["setAside", 1, 15, "45/3 * 0.5 + 90/12"],
  ["income", 12, 12600, "a year is twelve months"],
  ["expense", 12, 5580, ""],
  ["setAside", 12, 180, ""],
];

for (const [key, months, expected, why] of TOTALS) {
  test(`${key} over ${months} month(s) is ${expected}${why ? ` (${why})` : ""}`, () => close(summarize(entries, months)[key], expected));
}

test("categories group by parent, children as items, largest first", () => {
  const { expense, savings } = byCategory(entries);
  assert.deepEqual(expense.map(g => [g.name, g.rows, g.items.map(i => i.name)]), [["Home", 2, ["Rent", "Utility"]], ["Groceries", 1, [""]], ["Insurance", 1, [""]]]);
  assert.deepEqual(savings.find(g => g.name === "Emergency")!.items.map(i => i.name), ["", "Joint"]);
});

test("sections total in note order", () => {
  assert.deepEqual(bySection(entries).map(s => [s.section, s.rows]), [["Income", 2], ["Shared", 2], ["Personal", 1], ["Yearly", 1], ["Savings", 3]]);
  close(bySection(entries, 12)[0].amount, 12600);
});

const VARIANTS: [string[], string[][]][] = [
  [["Saúde", "saude", "Casa"], [["Saúde", "saude"]]],
  [["Casa > Água", "casa > agua"], [["Casa > Água", "casa > agua"]]],
  [["Casa", "Casa > Água"], []],
];

for (const [names, expected] of VARIANTS) {
  test(`variants of ${names.join(", ")}`, () => assert.deepEqual(variants(names.map(category => ({ ...entries[0], category }))), expected));
}
