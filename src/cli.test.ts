import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const cli = new URL("./cli.ts", import.meta.url).pathname;
const fixture = readFileSync(new URL("../fixtures/budget.md", import.meta.url), "utf8");

function vault(text = fixture): string {
  const dir = mkdtempSync(join(tmpdir(), "fin-"));
  writeFileSync(join(dir, "budget.md"), text);
  return dir;
}

function fin(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args, "--dir", dir], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", LANG: "C" } });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const json = (dir: string, ...args: string[]) => JSON.parse(fin(dir, ...args, "--json").out);
const note = (dir: string) => readFileSync(join(dir, "budget.md"), "utf8");

test("summary prints monthly and yearly totals", () => {
  const { out, code } = fin(vault(), "summary");
  assert.equal(code, 0);
  assert.match(out, /Unallocated\s+415\.00\s+4,980\.00/);
  assert.match(out, /To the joint account\s+277\.50\s+3,330\.00/);
  assert.match(out, /Set aside for non-monthly bills\s+15\.00\s+180\.00/);
});

test("entries lists rows with their ids, matching without accents", () => {
  const { out } = fin(vault(), "entries", "hôme");
  assert.match(out, /^budget\.md:18 {2}Home > Rent \(Rent\) {2}500\.00 monthly expense, split 0\.5, 250\.00\/mo$/m);
  assert.equal(out.trim().split("\n").length, 2);
});

test("sections lists the headings that hold a budget table", () => {
  assert.deepEqual(json(vault(), "sections").map((s: { heading: string }) => s.heading),
    ["Income", "Shared expenses", "Personal expenses", "Yearly", "Savings, with a per-row Type column"]);
});

test("set rewrites one amount and keeps the table aligned", () => {
  const dir = vault();
  const { out, code } = fin(dir, "set", "budget.md:18", "--category", "home > rent", "--amount", "612.5");
  assert.equal(code, 0);
  assert.match(out, /Unallocated\s+415\.00\s+358\.75/);
  assert.match(note(dir), /^\| Home > Rent {4}\| Rent {8}\| 612\.50 \| {11}\|$/m);
});

test("set takes negative amounts and differences", () => {
  const dir = vault();
  assert.equal(json(dir, "set", "budget.md:18", "--category=Home > Rent", "--amount=-20").set.amount, -20);
  assert.equal(json(dir, "set", "budget.md:18", "--category=Home > Rent", "--by=-5").set.amount, -25);
});

test("set refuses a row whose category or amount changed", () => {
  const dir = vault();
  assert.match(fin(dir, "set", "budget.md:18", "--category", "Groceries", "--amount", "600").err, /is 'Home > Rent'; pass it as --category/);
  const { err, code } = fin(dir, "set", "budget.md:18", "--category", "Home > Rent", "--amount", "600", "--was", "450");
  assert.equal(code, 4);
  assert.match(err, /changed since it was read: it now holds 500/);
  assert.equal(note(dir), fixture);
});

test("a dry run reports the change without saving it", () => {
  const dir = vault();
  const set = json(dir, "set", "budget.md:18", "--category", "Home > Rent", "--by", "+100", "--dry-run");
  assert.equal(set.dryRun, true);
  assert.equal(set.after.unallocated - set.before.unallocated, -50);
  const added = json(dir, "add", "--under", "personal", "--category", "Gym", "--amount", "35", "--dry-run");
  assert.equal(added.added.amount, 35);
  assert.equal(note(dir), fixture);
});

test("add finds the section across notes, preferring an exact heading", () => {
  const dir = vault();
  writeFileSync(join(dir, "extra.md"), "## Personal expenses extra\n<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Amount |\n| --- | ---: |\n| X | 1 |\n");
  const { out, code } = fin(dir, "add", "--under", "personal expenses", "--category", "Gym", "--amount", "35");
  assert.equal(code, 0, out);
  assert.match(out, /^Added budget\.md:27 'Gym'/);
  assert.match(note(dir), /\| Groceries \| Groceries {3}\| {4}200 \|\n\| Gym {7}\| {13}\| {5}35 \|/);
  assert.match(fin(dir, "add", "--under", "personal", "--category", "Y", "--amount", "1").err, /matches 2 sections/);
});

test("add keeps values inside their cell", () => {
  const dir = vault();
  assert.match(fin(dir, "add", "--under", "personal", "--category", "X", "--amount", "5", "--description", "a\n\n```js").err, /cannot contain line breaks/);
  assert.equal(note(dir), fixture);
  assert.equal(json(dir, "add", "--under", "personal", "--category", "X", "--amount", "5", "--description", "A | B").added.description, "A | B");
});

test("add refuses a row that would add a problem, or a column the table lacks", () => {
  const dir = vault();
  assert.match(fin(dir, "add", "--under", "savings", "--category", "X", "--amount", "5", "--type", "bogus").err, /would add problems/);
  assert.match(fin(dir, "add", "--under", "personal", "--category", "X", "--amount", "5", "--split", "0.5").err, /has no split column/);
  assert.equal(note(dir), fixture);
});

test("an existing problem elsewhere does not block changes", () => {
  const broken = fixture.replace("| Insurance | Insurance   |     90 |", "| Insurance | Insurance   | 1.234 |");
  const dir = vault(broken);
  assert.equal(fin(dir, "add", "--under", "personal", "--category", "Gym", "--amount", "35").code, 0);
  assert.equal(fin(dir, "remove", "budget.md:26", "--category", "groceries").code, 0);
});

test("add keeps a note's CRLF line endings", () => {
  const dir = vault(fixture.replaceAll("\n", "\r\n"));
  assert.equal(fin(dir, "add", "--under", "personal", "--category", "Gym", "--amount", "35").code, 0);
  assert.doesNotMatch(note(dir), /[^\r]\n/);
});

test("remove deletes the row", () => {
  const dir = vault();
  assert.equal(fin(dir, "remove", "budget.md:26", "--category", "groceries", "--was", "200").code, 0);
  assert.doesNotMatch(note(dir), /Groceries/);
});

test("--json gives programs plain numbers and row ids", () => {
  const dir = vault();
  const summary = json(dir, "summary");
  assert.equal(summary.month.unallocated, 415);
  assert.equal(summary.year.sharedTransfer, 3330);
  assert.deepEqual(summary.problems, []);
  const [rent] = json(dir, "entries", "rent");
  assert.deepEqual(rent, { id: "budget.md:18", category: "Home > Rent", description: "Rent", amount: 500, frequency: "monthly", kind: "expense", split: 0.5, monthly: 250, section: "Shared expenses" });
  const set = json(dir, "set", rent.id, "--category", rent.category, "--amount", "600");
  assert.equal(set.previous.amount, 500);
  assert.equal(set.set.amount, 600);
  assert.equal(set.after.unallocated - set.before.unallocated, -50);
});

test("set renames a row in place, keeping its amount", () => {
  const dir = vault();
  const r = json(dir, "set", "budget.md:26", "--category", "Groceries", "--to-category", "Food > Groceries", "--to-description", "Weekly shop");
  assert.equal(r.previous.category, "Groceries");
  assert.deepEqual([r.set.category, r.set.description, r.set.amount], ["Food > Groceries", "Weekly shop", 200]);
  assert.equal(r.after.unallocated, r.before.unallocated);
  assert.match(note(dir), /^\| Food > Groceries \| Weekly shop \| {4}200 \|$/m);
  assert.match(fin(dir, "set", "budget.md:26", "--category", "Food > Groceries", "--to-category", "x\ny").err, /cannot contain line breaks/);
});

test("set can rename and change the amount together, but not with two amounts", () => {
  const dir = vault();
  const r = json(dir, "set", "budget.md:26", "--category", "Groceries", "--to-category", "Food", "--amount", "250");
  assert.deepEqual([r.set.category, r.set.amount], ["Food", 250]);
  assert.equal(fin(dir, "set", "budget.md:26", "--category", "Food", "--amount", "1", "--by", "2").code, 2);
  assert.equal(fin(dir, "set", "budget.md:26", "--category", "Food").code, 2);
});

test("add accepts a value the table lacks a column for when it is the marker default", () => {
  const dir = vault();
  assert.equal(json(dir, "add", "--under", "personal", "--category", "Gym", "--amount", "35", "--type", "Expense").added.kind, "expense");
  assert.match(fin(dir, "add", "--under", "personal", "--category", "X", "--amount", "5", "--type", "savings").err, /has no type column/);
});

test("categories lists each kind's categories with sub-categories and row counts", () => {
  const { expense, savings } = json(vault(), "categories");
  assert.deepEqual(expense.map((g: { name: string }) => g.name), ["Home", "Groceries", "Insurance"]);
  assert.deepEqual([expense[0].amount, expense[0].rows, expense[0].items.length], [257.5, 2, 2]);
  assert.equal(savings.find((g: { name: string }) => g.name === "Emergency").rows, 2);
  assert.equal(json(vault(), "categories", "--period", "year").expense[0].amount, 3090);
});

const categoriesOf = (dir: string) => json(dir, "entries").map((r: { category: string }) => r.category);

test("rename-category renames a category and its sub-categories", () => {
  const dir = vault();
  const r = json(dir, "rename-category", "--from", "home", "--to", "House");
  assert.deepEqual(r.renamed.map((x: { to: string }) => x.to), ["House > Rent", "House > Utility"]);
  assert.equal(r.merged, false);
  assert.match(note(dir), /^\| House > Rent {3}\| Rent {8}\|/m);
  assert.ok(categoriesOf(dir).includes("House > Utility"));
});

test("rename-category renames one sub-category and leaves its siblings", () => {
  const dir = vault();
  json(dir, "rename-category", "--from", "Home>Rent", "--to", "Home > Lease");
  const names = categoriesOf(dir);
  assert.ok(names.includes("Home > Lease") && names.includes("Home > Utility") && !names.includes("Home > Rent"));
});

test("rename-category merges into an existing category and says so", () => {
  const dir = vault();
  assert.equal(json(dir, "rename-category", "--from", "Insurance", "--to", "Groceries").merged, true);
  assert.equal(json(dir, "categories").expense.find((g: { name: string }) => g.name === "Groceries").rows, 2);
});

test("rename-category refuses no match, a changed count, and line breaks; a dry run writes nothing", () => {
  const dir = vault();
  assert.match(fin(dir, "rename-category", "--from", "Nope", "--to", "X").err, /no category 'Nope'/);
  assert.match(fin(dir, "rename-category", "--from", "Home", "--to", "House", "--count", "3").err, /changed since it was read: it now has 2 rows/);
  assert.match(fin(dir, "rename-category", "--from", "Home", "--to", "A\nB").err, /cannot contain line breaks/);
  assert.equal(json(dir, "rename-category", "--from", "Home", "--to", "House", "--count", "2", "--dry-run").renamed.length, 2);
  assert.equal(note(dir), fixture);
});

test("rename-category changes every note that holds the category", () => {
  const dir = vault();
  writeFileSync(join(dir, "extra.md"), "<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Amount |\n| --- | ---: |\n| Home > Cleaning | 40 |\n");
  const r = json(dir, "rename-category", "--from", "Home", "--to", "House");
  assert.deepEqual(r.notes.sort(), ["budget.md", "extra.md"]);
  assert.match(readFileSync(join(dir, "extra.md"), "utf8"), /\| House > Cleaning \|/);
});

test("rename-category keeps names with emoji and accents whole", () => {
  const dir = vault();
  writeFileSync(join(dir, "trips.md"), "<!-- fin:budget type=expense frequency=yearly -->\n\n| Category | Amount |\n| --- | ---: |\n| ✈️ Viagens > Voos | 300 |\n| Poupança > Férias | 100 |\n");
  json(dir, "rename-category", "--from", "✈️ Viagens", "--to", "Ferias");
  json(dir, "rename-category", "--from", "poupanca", "--to", "Reserva");
  const text = readFileSync(join(dir, "trips.md"), "utf8");
  assert.match(text, /\| Ferias > Voos +\|/);
  assert.match(text, /\| Reserva > Férias +\|/);
});

test("names are tidied: spacing around > and empty parts do not matter", () => {
  const dir = vault();
  assert.equal(fin(dir, "set", "budget.md:18", "--category", "home>rent", "--amount", "600").code, 0);
  assert.deepEqual(json(dir, "rename-category", "--from", "Home", "--to", "House >").renamed.map((r: { to: string }) => r.to), ["House > Rent", "House > Utility"]);
  assert.match(fin(dir, "rename-category", "--from", "House", "--to", " > ").err, /--to cannot be empty/);
});

test("exit codes tell programs why a change was refused", () => {
  const dir = vault();
  assert.equal(fin(dir, "add", "--under", "savings", "--category", "X", "--amount", "5", "--type", "bogus").code, 3);
  assert.equal(fin(dir, "rename-category", "--from", "Home", "--to", "House", "--count", "3").code, 4);
  assert.match(fin(dir, "rename-category", "--from", "Home", "--to", "House", "--count", "two").err, /--count must be a number/);
});

test("sections lists every table with its monthly total; a second table under a heading gets a number", () => {
  const dir = vault();
  writeFileSync(join(dir, "budget.md"), `${fixture}\n<!-- fin:budget type=expense frequency=monthly -->\n\n| Category | Amount |\n| --- | ---: |\n| Books | 12 |\n`);
  const found = json(dir, "sections");
  const last = found[found.length - 1];
  assert.deepEqual([last.heading, last.amount, last.rows], ["Savings, with a per-row Type column (2)", 12, 1]);
  assert.equal(found[0].amount, 1050);
  assert.equal(json(dir, "add", "--under", "Savings, with a per-row Type column (2)", "--category", "Pens", "--amount", "3").added.section,
    "Savings, with a per-row Type column (2)");
});

test("add compares a marker's split default by value", () => {
  const dir = vault();
  assert.equal(fin(dir, "add", "--under", "shared", "--category", "Home > Water", "--amount", "30", "--split", "0,50").code, 0);
});

test("summary reports categories spelled more than one way; rename tells which kinds it spans", () => {
  const dir = vault(fixture.replace("| Insurance | Insurance   |", "| groceries | Insurance   |"));
  assert.deepEqual(json(dir, "summary").variants, [["Groceries", "groceries"]]);
  assert.deepEqual(json(dir, "rename-category", "--from", "Emergency", "--to", "Reserve", "--dry-run").kinds, ["savings"]);
});
