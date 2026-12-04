import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const cli = new URL("./cli.ts", import.meta.url).pathname;

function vault(): string {
  const dir = mkdtempSync(join(tmpdir(), "fin-"));
  copyFileSync(new URL("../fixtures/budget.md", import.meta.url), join(dir, "budget.md"));
  return dir;
}

function fin(dir: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args, "--dir", dir], { encoding: "utf8", env: { ...process.env, LANG: "C" } });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

const note = (dir: string) => readFileSync(join(dir, "budget.md"), "utf8");

test("summary prints monthly and yearly totals", () => {
  const { out, code } = fin(vault(), "summary");
  assert.equal(code, 0);
  assert.match(out, /Unallocated\s+415\.00\s+4,980\.00/);
  assert.match(out, /Shared transfer\s+277\.50\s+3,330\.00/);
});

test("entries lists rows with their ids, matching without accents", () => {
  const { out } = fin(vault(), "entries", "hôme");
  assert.match(out, /^budget\.md:18 {2}Home > Rent \(Rent\) {2}500\.00 monthly expense, split 0\.5, 250\.00\/mo$/m);
  assert.equal(out.trim().split("\n").length, 2);
});

test("what-if changes the totals but not the note", () => {
  const dir = vault();
  const { out } = fin(dir, "summary", "--adjust", "budget.md:18=+100");
  assert.match(out, /Unallocated\s+415\.00\s+365\.00/);
  assert.equal(note(dir), readFileSync(new URL("../fixtures/budget.md", import.meta.url), "utf8"));
});

test("set rewrites one amount and keeps the table aligned", () => {
  const dir = vault();
  const { out, code } = fin(dir, "set", "budget.md:18", "612.5", "--category", "home > rent");
  assert.equal(code, 0);
  assert.match(out, /Unallocated\s+415\.00\s+358\.75/);
  assert.match(note(dir), /^\| Home > Rent {4}\| Rent {8}\| 612\.50 \| {11}\|$/m);
});

test("set refuses a row whose category does not match", () => {
  const dir = vault();
  const { err, code } = fin(dir, "set", "budget.md:18", "600", "--category", "Groceries");
  assert.equal(code, 2);
  assert.match(err, /is 'Home > Rent'; pass it as --category/);
});

test("add appends a row to the table under a heading", () => {
  const dir = vault();
  const { out, code } = fin(dir, "add", "budget.md", "--under", "personal", "--category", "Gym", "--amount", "35");
  assert.equal(code, 0);
  assert.match(out, /^Added budget\.md:27 'Gym'/);
  assert.match(note(dir), /\| Groceries \| Groceries {3}\| {4}200 \|\n\| Gym {7}\| {13}\| {5}35 \|/);
});

test("add refuses a row that would add a problem", () => {
  const dir = vault();
  const { err, code } = fin(dir, "add", "budget.md", "--under", "savings", "--category", "X", "--amount", "5", "--type", "bogus");
  assert.equal(code, 2);
  assert.match(err, /not saved, the change would add problems/);
  assert.doesNotMatch(note(dir), /\| X /);
});

test("add refuses a value the table has no column for", () => {
  const dir = vault();
  const { err, code } = fin(dir, "add", "budget.md", "--under", "personal", "--category", "X", "--amount", "5", "--split", "0.5");
  assert.equal(code, 2);
  assert.match(err, /has no split column/);
  assert.doesNotMatch(note(dir), /\| X /);
});

test("remove deletes the row", () => {
  const dir = vault();
  const { code } = fin(dir, "remove", "budget.md:26", "--category", "groceries");
  assert.equal(code, 0);
  assert.doesNotMatch(note(dir), /Groceries/);
});

test("--json gives programs plain numbers and row ids", () => {
  const dir = vault();
  const summary = JSON.parse(fin(dir, "summary", "--json").out);
  assert.equal(summary.month.unallocated, 415);
  assert.equal(summary.year.sharedTransfer, 3330);
  assert.deepEqual(summary.problems, []);
  const [rent] = JSON.parse(fin(dir, "entries", "rent", "--json").out);
  assert.deepEqual(rent, { id: "budget.md:18", category: "Home > Rent", description: "Rent", amount: 500, frequency: "monthly", kind: "expense", split: 0.5, monthly: 250 });
  const set = JSON.parse(fin(dir, "set", rent.id, "600", "--category", rent.category, "--json").out);
  assert.equal(set.from, 500);
  assert.equal(set.set.amount, 600);
  assert.equal(set.after.unallocated - set.before.unallocated, -50);
});
