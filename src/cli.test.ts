import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const cli = new URL("./cli.ts", import.meta.url).pathname;
const fixture = readFileSync(new URL("../fixtures/budget.md", import.meta.url), "utf8");
const extra = "<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Amount |\n| --- | ---: |\n| Home > Cleaning | 40 |\n";

interface Case {
  name: string;
  run: string[];
  before?: string[][];               // commands run first, each expected to succeed
  notes?: { [file: string]: string };   // replaces or adds notes; budget.md is the fixture
  code?: number;                     // 0 unless set
  out?: RegExp;
  err?: RegExp;
  json?: [string, unknown][];       // dotted paths into the --json output
  after?: { [file: string]: RegExp | "unchanged" };
}

const CASES: Case[] = [
  // reading
  { name: "summary prints monthly and yearly totals", run: ["summary"], out: /Unallocated\s+415\.00\s+4,980\.00[\s\S]*To the joint account\s+277\.50[\s\S]*Set aside for non-monthly bills\s+15\.00\s+180\.00/ },
  { name: "summary formats a currency", run: ["summary", "--currency", "EUR"], out: /Unallocated\s+€415\.00/ },
  { name: "categories list each kind with row counts", run: ["categories"], out: /^Income\n {2}Salary {2}1,000\.00 \(1 row\)[\s\S]*\nExpense\n {2}Home {2}257\.50 \(2 rows\)\n {4}Rent {2}250\.00\n {4}Utility {2}7\.50\n/ },
  { name: "sections list each table with its total", run: ["sections"], out: /^budget\.md > Income {2}1,050\.00\/mo \(2 rows\)\nbudget\.md > Shared expenses {2}257\.50\/mo \(2 rows\)/ },
  { name: "summary gives programs plain numbers", run: ["summary", "--json"], json: [["month.unallocated", 415], ["year.sharedTransfer", 3330], ["problems", []]] },
  { name: "summary formats amounts in the given currency", run: ["summary", "--currency", "EUR"], out: /Unallocated\s+€415\.00/ },
  { name: "summary reports categories spelled more than one way", run: ["summary", "--json"], notes: { "budget.md": fixture.replace("| Insurance | Insurance   |", "| groceries | Insurance   |") }, json: [["variants", [["Groceries", "groceries"]]]] },
  { name: "entries match without accents", run: ["entries", "hôme"], out: /^budget\.md:18 {2}Home > Rent \(Rent\) {2}500\.00 monthly expense, split 0\.5, 250\.00\/mo\nbudget\.md:19 / },
  { name: "entries give programs the row contract", run: ["entries", "rent", "--json"], json: [["0", { id: "budget.md:18", category: "Home > Rent", description: "Rent", amount: 500, frequency: "monthly", kind: "expense", split: 0.5, monthly: 250, section: "Shared expenses" }]] },
  { name: "sections number a second table under one heading", run: ["sections", "--json"], notes: { "budget.md": `${fixture}\n${extra}` }, json: [["0.amount", 1050], ["5.section", "Savings, with a per-row Type column (2)"], ["5.rows", 1]] },

  // set
  { name: "set rewrites an amount and keeps the table aligned", run: ["set", "budget.md:18", "--category", "home > rent", "--amount", "612.5"], out: /Unallocated\s+415\.00\s+358\.75/, after: { "budget.md": /^\| Home > Rent {4}\| Rent {8}\| 612\.50 \| {11}\|$/m } },
  { name: "set takes a difference", run: ["set", "budget.md:18", "--category=Home > Rent", "--by=-5", "--json"], json: [["set.amount", 495]] },
  { name: "set takes a negative amount", run: ["set", "budget.md:18", "--category=Home > Rent", "--amount=-20", "--json"], json: [["set.amount", -20]] },
  { name: "set reports the amount it stored", run: ["set", "budget.md:18", "--category", "Home > Rent", "--by", "0.335"], out: /500\.00 -> 500\.33 monthly/, after: { "budget.md": /\| 500\.33 \|/ } },
  { name: "set renames a row in place, keeping its amount", run: ["set", "budget.md:26", "--category", "Groceries", "--to-category", "Food > Groceries", "--to-description", "Weekly shop", "--json"], json: [["set.category", "Food > Groceries"], ["set.description", "Weekly shop"], ["set.amount", 200]] },
  { name: "set renames and changes the amount together", run: ["set", "budget.md:26", "--category", "Groceries", "--to-category", "Food", "--amount", "250", "--json"], json: [["set.category", "Food"], ["set.amount", 250]] },
  { name: "set changes a row written with an empty part", run: ["set", "budget.md:18", "--category", "Home > Rent", "--amount", "600"], notes: { "budget.md": fixture.replace("| Home > Rent    |", "| Home >> Rent   |") } },
  { name: "set refuses a row whose category changed", run: ["set", "budget.md:18", "--category", "Groceries", "--amount", "600"], code: 2, err: /is 'Home > Rent'; pass it as --category/, after: { "budget.md": "unchanged" } },
  { name: "set refuses a column the table lacks", run: ["set", "extra.md:5", "--category", "Home > Cleaning", "--to-description", "x"], notes: { "extra.md": extra }, code: 2, err: /the table holding extra\.md:5 has no description column/ },
  { name: "set refuses a change that would add a problem", run: ["set", "budget.md:26", "--category", "Groceries", "--to-category", " "], code: 3, err: /would add problems:\n {2}budget\.md:22 row 1: missing category/, after: { "budget.md": "unchanged" } },
  { name: "set refuses an id with no row", run: ["set", "budget.md:3", "--category", "X", "--amount", "1"], code: 2, err: /no budget row at budget\.md:3/ },
  { name: "set refuses two amounts", run: ["set", "budget.md:26", "--category", "Groceries", "--amount", "1", "--by", "2"], code: 2 },
  { name: "set refuses nothing to change", run: ["set", "budget.md:26", "--category", "Groceries"], code: 2 },
  { name: "set refuses an option it does not know", run: ["set", "budget.md:26", "--bogus"], code: 2 },
  { name: "set refuses a negative amount written as a separate word", run: ["set", "budget.md:26", "--category", "Groceries", "--amount", "-20"], code: 2 },
  { name: "set refuses a line break in a name", run: ["set", "budget.md:26", "--category", "Groceries", "--to-category", "x\ny"], code: 2, err: /cannot contain line breaks/ },
  { name: "set refuses a field the table has no column for", run: ["set", "extra.md:5", "--category", "Home > Cleaning", "--to-description", "x"], notes: { "extra.md": extra }, code: 2, err: /the table holding extra\.md:5 has no description column/ },
  { name: "set refuses a change that would add a problem", run: ["set", "budget.md:26", "--category", "Groceries", "--to-category", ""], code: 3, err: /missing category/, after: { "budget.md": "unchanged" } },
  { name: "a dry run reports without saving", run: ["set", "budget.md:18", "--category", "Home > Rent", "--by", "+100", "--dry-run", "--json"], json: [["set.amount", 600], ["after.unallocated", 365]], after: { "budget.md": "unchanged" } },

  // add
  { name: "add prefers an exact heading across notes", run: ["add", "--section", "personal expenses", "--category", "Gym", "--amount", "35"],
    notes: { "extra.md": "## Personal expenses extra\n" + extra }, out: /^Added budget\.md:27 'Gym'/, after: { "budget.md": /\| Groceries \| Groceries {3}\| {4}200 \|\n\| Gym {7}\| {13}\| {5}35 \|/ } },
  { name: "add refuses a section that matches several", run: ["add", "--section", "personal", "--category", "Y", "--amount", "1"], notes: { "extra.md": "## Personal expenses extra\n" + extra }, code: 2, err: /matches 2 sections/ },
  { name: "add escapes a pipe in its cell", run: ["add", "--section", "personal", "--category", "X", "--amount", "5", "--description", "A | B", "--json"], json: [["added.description", "A | B"]] },
  { name: "add refuses a line break", run: ["add", "--section", "personal", "--category", "X", "--amount", "5", "--description", "a\n\n```js"], code: 2, err: /cannot contain line breaks/, after: { "budget.md": "unchanged" } },
  { name: "add refuses a row that would add a problem", run: ["add", "--section", "savings", "--category", "X", "--amount", "5", "--type", "bogus"], code: 3, err: /would add problems/, after: { "budget.md": "unchanged" } },
  { name: "add refuses a column the table lacks", run: ["add", "--section", "personal", "--category", "X", "--amount", "5", "--split", "0.5"], code: 2, err: /has no split column/ },
  { name: "add accepts the marker's default for a missing column", run: ["add", "--section", "personal", "--category", "Gym", "--amount", "35", "--type", "Expense", "--json"], json: [["added.kind", "expense"]] },
  { name: "add refuses a different value for a missing column", run: ["add", "--section", "personal", "--category", "X", "--amount", "5", "--type", "savings"], code: 2, err: /has no type column/ },
  { name: "add compares a split default by value", run: ["add", "--section", "shared", "--category", "Home > Water", "--amount", "30", "--split", "0,50"] },
  { name: "add works beside an existing problem", run: ["add", "--section", "personal", "--category", "Gym", "--amount", "35"], notes: { "budget.md": fixture.replace("|     90 |", "|  1.234 |") } },
  { name: "add keeps CRLF line endings", run: ["add", "--section", "personal", "--category", "Gym", "--amount", "35"], notes: { "budget.md": fixture.replaceAll("\n", "\r\n") }, after: { "budget.md": /^(?:[^\n]*\r\n)*[^\n]*$/ } },

  // remove
  { name: "remove deletes the row", run: ["remove", "budget.md:26", "--category", "groceries"], after: { "budget.md": /^(?![\s\S]*Groceries)/ } },
  { name: "remove refuses a row whose category changed", run: ["remove", "budget.md:26", "--category", "Rent"], code: 2, err: /is 'Groceries'/, after: { "budget.md": "unchanged" } },
  { name: "remove refuses a row whose category changed", run: ["remove", "budget.md:26", "--category", "Rent"], code: 2, err: /is 'Groceries'/, after: { "budget.md": "unchanged" } },

  // rename-category
  { name: "rename renames a category and its children", run: ["rename-category", "--from", "home", "--to", "House", "--json"], json: [["renamed", [{ id: "budget.md:18", from: "Home > Rent" }, { id: "budget.md:19", from: "Home > Utility" }]], ["merged", false]], after: { "budget.md": /^\| House > Rent {3}\| Rent {8}\|/m } },
  { name: "rename renames one child and leaves its siblings", run: ["rename-category", "--from", "Home>Rent", "--to", "Home > Lease"], after: { "budget.md": /Home > Lease[\s\S]*Home > Utility/ } },
  { name: "rename merges into an existing category", run: ["rename-category", "--from", "Insurance", "--to", "Groceries", "--json"], json: [["merged", true]] },
  { name: "rename changes every note that holds the category", run: ["rename-category", "--from", "Home", "--to", "House", "--json"], notes: { "extra.md": extra }, json: [["notes", ["budget.md", "extra.md"]]], after: { "extra.md": /\| House > Cleaning \|/ } },
  { name: "rename saves no note when one is refused", run: ["rename-category", "--from", "Home", "--to", "A\nB"], notes: { "extra.md": extra }, code: 2, err: /cannot contain line breaks/, after: { "budget.md": "unchanged", "extra.md": "unchanged" } },
  { name: "rename keeps emoji and accents whole", run: ["rename-category", "--from", "poupanca", "--to", "Reserva"], before: [["rename-category", "--from", "✈️ Viagens", "--to", "Ferias"]],
    notes: { "trips.md": "<!-- fin:budget type=expense frequency=yearly -->\n\n| Category | Amount |\n| --- | ---: |\n| ✈️ Viagens > Voos | 300 |\n| Poupança > Férias | 100 |\n" },
    after: { "trips.md": /\| Ferias > Voos +\|[\s\S]*\| Reserva > Férias +\|/ } },
  { name: "rename tidies the new name", run: ["rename-category", "--from", "Home", "--to", "House >"], after: { "budget.md": /\| House > Rent / } },
  { name: "rename refuses an empty name", run: ["rename-category", "--from", "Home", "--to", " > "], code: 2, err: /--to cannot be empty/ },
  { name: "rename refuses an unknown category", run: ["rename-category", "--from", "Nope", "--to", "X"], code: 2, err: /no category 'Nope'/ },
  { name: "rename says which kinds it spans", run: ["rename-category", "--from", "Emergency", "--to", "Reserve", "--dry-run", "--json"], json: [["kinds", ["savings"]]], after: { "budget.md": "unchanged" } },

  // usage
  { name: "no command prints usage", run: [], code: 2, err: /^usage: fin/ },
  { name: "an unknown command prints usage", run: ["toString"], code: 2, err: /^usage: fin/ },
];

function vault(notes: { [file: string]: string }): string {
  const dir = mkdtempSync(join(tmpdir(), "fin-"));
  for (const [file, text] of Object.entries(notes)) writeFileSync(join(dir, file), text);
  return dir;
}

function fin(dir: string, args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args, "--dir", dir], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", LANG: "C" } });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const at = (data: unknown, path: string) => path.split(".").reduce((x, k) => (x as { [k: string]: unknown })[k], data);

for (const c of CASES) {
  test(c.name, () => {
    const notes: { [file: string]: string } = { "budget.md": fixture, ...c.notes };
    const dir = vault(notes);
    for (const args of c.before ?? []) assert.equal(fin(dir, args).code, 0, `before: ${args.join(" ")}`);
    const r = fin(dir, c.run);
    assert.equal(r.code, c.code ?? 0, r.err);
    if (c.out) assert.match(r.out, c.out);
    if (c.err) assert.match(r.err, c.err);
    for (const [path, expected] of c.json ?? []) assert.deepEqual(at(JSON.parse(r.out), path), expected, path);
    for (const [file, expected] of Object.entries(c.after ?? {})) {
      const text = readFileSync(join(dir, file), "utf8");
      if (expected === "unchanged") assert.equal(text, notes[file], file);
      else assert.match(text, expected, file);
    }
  });
}
