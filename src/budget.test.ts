import assert from "node:assert/strict";
import { test } from "node:test";
import { type Row, type Written, defaultsOf, fold, headerProblems, isBudgetShaped, monthly, parseAmount, sameValue, tidy, toRow } from "./budget.ts";

const AMOUNTS: [string, number][] = [
  ["1234.5", 1234.5], ["1234,5", 1234.5], ["1.234,56", 1234.56], ["1,234.56", 1234.56], ["1 234", 1234],
  ["1,234,567", 1234567], ["-20", -20], ["45€", 45], ["$12", 12], ["0", 0], ["0.480", 0.48],
  ["1.234", NaN], ["1,234", NaN], ["1.2.3", NaN], ["1,234,56", NaN], ["12abc", NaN], ["5.", NaN], ["", NaN],
];

for (const [raw, expected] of AMOUNTS) {
  test(`amount '${raw}' reads as ${expected}`, () => assert.equal(parseAmount(raw), expected));
}

const row: Row = { category: "Home > Rent", description: "", amount: 10, kind: "expense", frequency: "monthly", split: null };
const written: Written = { category: "Home > Rent", amount: "10", type: "expense", frequency: "monthly" };

const ROWS: [string, Written, object][] = [
  ["a complete row", written, { row }],
  ["names tidied and kinds in any case", { ...written, category: "Home >> Rent ", type: "Expense" }, { row }],
  ["a split", { ...written, split: "0,5" }, { row: { ...row, split: 0.5 } }],
  ["missing category", { ...written, category: undefined }, { problems: ["missing category"] }],
  ["ambiguous amount", { ...written, amount: "1.234" }, { problems: ["invalid or ambiguous amount '1.234'"] }],
  ["unknown type", { ...written, type: undefined }, { problems: ["type must be income, expense or savings, got ''"] }],
  ["unknown frequency", { ...written, frequency: "weekly" }, { problems: ["frequency must be monthly, quarterly or yearly, got 'weekly'"] }],
  ["split out of range", { ...written, split: "2" }, { problems: ["split must be between 0 and 1, got '2'"] }],
  ["split on income", { ...written, type: "income", split: "0.5" }, { problems: ["split does not apply to income"] }],
  ["every problem at once", { split: "x", type: "income" }, {
    problems: ["missing category", "invalid or ambiguous amount ''", "frequency must be monthly, quarterly or yearly, got ''",
      "split must be between 0 and 1, got 'x'", "split does not apply to income"],
  }],
];

for (const [name, input, expected] of ROWS) {
  test(`row: ${name}`, () => assert.deepEqual(toRow(input), expected));
}

const MARKERS: [string, [string, string][], ReturnType<typeof defaultsOf>][] = [
  ["known keys, in any case", [["type", "expense"], ["Split", "0.5"]], { defaults: { type: "expense", split: "0.5" }, problems: [] }],
  ["an unknown key", [["split-joint", "0.5"]], { defaults: {}, problems: ["unknown marker key 'split-joint' (expected type, frequency or split)"] }],
];

for (const [name, pairs, expected] of MARKERS) {
  test(`marker: ${name}`, () => assert.deepEqual(defaultsOf(pairs), expected));
}

const HEADERS: [string[], string[]][] = [
  [["category", "description", "amount", "type", "frequency", "split"], []],
  [["category", "notes"], ["missing column 'amount'"]],
  [["category", "amount", "freq", "types", "split joint"], ["unknown column 'freq', use 'frequency'", "unknown column 'types', use 'type'", "unknown column 'split joint', use 'split'"]],
];

for (const [header, expected] of HEADERS) {
  test(`header: ${header.join(", ")}`, () => assert.deepEqual(headerProblems(header), expected));
}

const MONTHLY: [Partial<Row>, number][] = [
  [{ amount: 120, frequency: "yearly", split: null }, 10],
  [{ amount: 45, frequency: "quarterly", split: 0.5 }, 7.5],
  [{ amount: 100, frequency: "monthly", split: 1 }, 100],
];

for (const [r, expected] of MONTHLY) {
  test(`monthly of ${JSON.stringify(r)} is ${expected}`, () => assert.equal(monthly({ ...row, ...r }), expected));
}

const NAMES: [(s: string) => string, string, string][] = [
  [tidy, " Home >> Rent > ", "Home > Rent"],
  [fold, " Saúde > Água ", "saude > agua"],
  [fold, "✈️ Viagens", "✈ viagens"],
];

for (const [f, input, expected] of NAMES) {
  test(`${f.name} '${input}' is '${expected}'`, () => assert.equal(f(input), expected));
}

const SHAPED: [string[], boolean][] = [[["category", "amount", "notes"], true], [["category", "notes"], false], [["name", "amount"], false]];

for (const [header, expected] of SHAPED) {
  test(`a table headed ${header.join(", ")} ${expected ? "is" : "is not"} budget-shaped`, () => assert.equal(isBudgetShaped(header), expected));
}

const SAME: [string, string | undefined, string | undefined, boolean][] = [
  ["type", "Expense", "expense", true],
  ["split", "0,50", "0.5", true],
  ["split", "1", "0.5", false],
  ["frequency", "weekly", "weekly", false],   // invalid on both sides is not the same value
  ["type", "expense", undefined, false],
];

for (const [name, a, b, expected] of SAME) {
  test(`${name} '${a}' and '${b}' ${expected ? "are" : "are not"} the same value`, () => assert.equal(sameValue(name, a, b), expected));
}
