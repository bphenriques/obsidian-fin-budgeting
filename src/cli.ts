import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Entry, fold, monthly, parseAmount, tidy } from "./budget.ts";
import { type BudgetTable, type Edit, type Note, addRow, isBudgetNote, looksLikeId, newProblems, parseNote, removeEntry, setFields } from "./notes.ts";
import { type Summary, byCategory, bySection, summarize, variants } from "./report.ts";

const USAGE = `usage: fin <command> [--dir <folder>] [--currency <ISO code>] [--json]
  summary
  entries [query]
  categories
  sections
  set <entry> --category <category> [--amount <amount> | --by <difference>] [--to-category <category>]
      [--to-description <text>] [--dry-run]
  add [<note>] --section <section> --category <category> --amount <amount>
      [--description <text>] [--type <type>] [--frequency <frequency>] [--split <share>] [--dry-run]
  remove <entry> --category <category> [--dry-run]
  rename-category --from <category> --to <name> [--dry-run]

<entry> is the path:line id that \`entries\` prints, and --category the row's category, which refuses the change if
the row moved. A section is the heading above a table. Amounts are absolute, so --amount=-20 sets a refund; --by
changes a row by a difference; --to-category and --to-description rename it in place. rename-category renames a
category and everything under it, in every note, merging into an existing name. --dry-run checks and reports a
change without saving it. --dir defaults to $FIN_DIR, then the current folder, and --currency to $FIN_CURRENCY.
--json prints results as JSON for programs, with amounts as plain numbers.

Exit codes: 2 for a usage error, 3 when a change would add problems.`;

const OPTIONS = {
  dir: { type: "string", default: process.env.FIN_DIR ?? "." },
  currency: { type: "string", default: process.env.FIN_CURRENCY },
  json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  category: { type: "string" },
  amount: { type: "string" },
  by: { type: "string" },
  "to-category": { type: "string" },
  "to-description": { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  section: { type: "string" },
  description: { type: "string" },
  type: { type: "string" },
  frequency: { type: "string" },
  split: { type: "string" },
} as const;

// The exit code tells programs why a change was refused, without reading the message.
class Refusal extends Error {
  code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}
const PROBLEMS = 3;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

interface Context {
  values: Values;
  args: string[];
  notes: Note[];
  entries: Entry[];
  problems: string[];
  fmt: (n: number) => string;
  save: (note: Note, text: string) => Change;
}

interface Change {
  saved: Note;
  before: Entry[];
  after: Entry[];
}

// ---- reading and writing the folder

function notesIn(dir: string, sub = ""): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap(d => {
    if (d.name.startsWith(".")) return [];
    const path = sub ? `${sub}/${d.name}` : d.name;
    return d.isDirectory() ? notesIn(dir, path) : d.name.endsWith(".md") ? [path] : [];
  });
}

const loadNotes = (dir: string) => notesIn(dir).map(path => parseNote(readFileSync(join(dir, path), "utf8"), path)).filter(isBudgetNote);

// Refuses a change that would add a problem to the note.
function checked(note: Note, text: string): Note {
  const after = parseNote(text, note.path);
  const fresh = newProblems(note.problems, after.problems);
  if (fresh.length) throw new Refusal(`not saved, the change would add problems:\n${fresh.map(e => `  ${e}`).join("\n")}`, PROBLEMS);
  return after;
}

// ---- formatting

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const lines = (xs: string[]) => xs.map(x => `  ${x}`).join("\n");

function money(currency: string | undefined): (n: number) => string {
  const f = new Intl.NumberFormat(undefined, currency ? { style: "currency", currency } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n => f.format(n);
}

// The JSON contract for a row: plain numbers and its id, for programs that compose their own text.
const rowOf = (e: Entry) => ({
  id: e.id, category: e.category, description: e.description, amount: e.amount,
  frequency: e.frequency, kind: e.kind, split: e.split, monthly: monthly(e), section: e.section,
});

const TOTALS: [string, keyof Summary, "shared"?][] = [
  ["Income", "income"], ["Expenses", "expense"], ["  Personal", "personal", "shared"], ["  Shared", "shared", "shared"],
  ["Savings", "savings"], ["Unallocated", "unallocated"], ["To the joint account", "sharedTransfer", "shared"],
  ["Set aside for non-monthly bills", "setAside"],
];

function totals(cols: Summary[], labels: string[], shared: boolean, fmt: (n: number) => string): string {
  const rows = TOTALS.filter(([, , only]) => shared || !only).map(([label, key]) => [label, ...cols.map(c => fmt(c[key]))]);
  const table = [["", ...labels], ...rows];
  const widths = table[0].map((_, k) => Math.max(...table.map(r => r[k].length)));
  return table.map(r => r.map((v, k) => (k === 0 ? v.padEnd(widths[k]) : v.padStart(widths[k]))).join("  ").trimEnd()).join("\n");
}

const isShared = (es: Entry[]) => es.some(e => e.split != null);

function warnings(problems: string[], spellings: string[][]): string {
  const out = [
    problems.length ? `Problems (these rows are left out):\n${lines(problems)}` : "",
    spellings.length ? `Categories spelled more than one way:\n${lines(spellings.map(g => g.join(" / ")))}` : "",
  ].filter(Boolean);
  return out.length ? `\n\n${out.join("\n\n")}` : "";
}

function outcome(c: Context, done: string, data: object, change: Change): string {
  const [before, after] = [summarize(change.before), summarize(change.after)];
  if (c.values.json) return JSON.stringify({ ...data, before, after });
  const shared = isShared([...change.before, ...change.after]);
  return `${c.values["dry-run"] ? "Not saved (dry run): " : ""}${done}\n\n${totals([before, after], ["Before /mo", "After /mo"], shared, c.fmt)}`;
}

// ---- arguments

function amountOf(raw: string, what: string): number {
  const value = parseAmount(raw);
  if (Number.isNaN(value)) throw new Refusal(`invalid ${what} '${raw}'`);
  return value;
}

// An edit's text and new id, or a refusal naming the option behind the value.
function edited(edit: Edit, option: (field: string) => string, missing: (fields: string[]) => string): { text: string; id: string } {
  if ("unwritable" in edit) throw new Refusal(`${option(edit.unwritable)} cannot contain line breaks`);
  if ("missing" in edit) throw new Refusal(missing(edit.missing));
  return edit;
}

function findEntry(c: Context, id: string | undefined, category: string | undefined) {
  if (!looksLikeId(id ?? "")) throw new Refusal(`entry must be path:line, got '${id}'`);
  const entry = c.entries.find(e => e.id === id);
  const note = c.notes.find(n => n.path === entry?.note);
  if (!note || !entry) throw new Refusal(`no budget row at ${id}; list them again with \`fin entries\``);
  if (!category || fold(tidy(category)) !== fold(entry.category)) throw new Refusal(`${id} is '${entry.category}'; pass it as --category to confirm`);
  return { note, entry };
}

// ---- commands

const summary = (c: Context) => {
  const [month, year, spellings] = [summarize(c.entries), summarize(c.entries, 12), variants(c.entries)];
  if (c.values.json) return JSON.stringify({ month, year, problems: c.problems, variants: spellings });
  return totals([month, year], ["Monthly", "Yearly"], isShared(c.entries), c.fmt) + warnings(c.problems, spellings);
};

const entries = (c: Context) => {
  const query = fold(c.args.join(" "));
  const hits = c.entries.filter(e => fold(`${e.category} ${e.description} ${e.note}`).includes(query));
  if (c.values.json) return JSON.stringify(hits.map(rowOf));
  if (!hits.length) return `No budget rows match '${c.args.join(" ")}'.`;
  return hits.map(e => {
    const extra = [e.split != null && `split ${e.split}`, (e.frequency !== "monthly" || e.split != null) && `${c.fmt(monthly(e))}/mo`].filter(Boolean);
    return `${e.id}  ${e.category}${e.description ? ` (${e.description})` : ""}  ${c.fmt(e.amount)} ${e.frequency} ${e.kind}${extra.length ? `, ${extra.join(", ")}` : ""}`;
  }).join("\n");
};

const categories = (c: Context) => {
  const kinds = byCategory(c.entries);
  if (c.values.json) return JSON.stringify(kinds);
  return Object.entries(kinds).filter(([, gs]) => gs.length).map(([kind, gs]) => [
    `${kind[0].toUpperCase()}${kind.slice(1)}`,
    ...gs.flatMap(g => [`  ${g.name}  ${c.fmt(g.amount)} (${plural(g.rows, "row")})`,
      ...g.items.filter(i => i.name).map(i => `    ${i.name}  ${c.fmt(i.amount)}`)]),
  ].join("\n")).join("\n\n");
};

const sections = (c: Context) => {
  const totalsOf = bySection(c.entries);
  const found = c.notes.flatMap(n => n.tables.map(t => totalsOf.find(s => s.note === n.path && s.section === t.section)
    ?? { note: n.path, section: t.section, amount: 0, rows: 0 }));
  return c.values.json ? JSON.stringify(found) : found.map(s => `${s.note} > ${s.section}  ${c.fmt(s.amount)}/mo (${plural(s.rows, "row")})`).join("\n");
};

const set = (c: Context) => {
  const { values: v, args: [id] } = c;
  const renames = { category: v["to-category"], description: v["to-description"] };
  const amounts = [v.amount, v.by].filter(x => x != null).length;
  if (!id || amounts > 1 || (!amounts && renames.category == null && renames.description == null)) throw new Refusal(USAGE);
  const { note, entry } = findEntry(c, id, v.category);
  const value = v.amount != null ? amountOf(v.amount, "--amount")
    : v.by != null ? entry.amount + amountOf(v.by.replace(/^\+/, ""), "--by") : entry.amount;
  const values = {
    ...(amounts ? { amount: value } : {}),
    ...Object.fromEntries(Object.entries(renames).filter((x): x is [string, string] => x[1] != null)),
  };
  const edit = edited(setFields(note, entry, values), field => `--to-${field}`, ([field]) => `the table holding ${id} has no ${field} column`);
  const change = c.save(note, edit.text);
  const updated = change.saved.entries.find(e => e.id === entry.id)!;
  const what = [
    renames.category != null && `category -> '${updated.category}'`,
    renames.description != null && `description -> '${updated.description}'`,
    amounts && `${c.fmt(entry.amount)} -> ${c.fmt(updated.amount)} ${entry.frequency}`,
  ].filter(Boolean).join(", ");
  return outcome(c, `Set ${id} '${entry.category}': ${what}.`, { set: rowOf(updated) }, change);
};

// The one table --section names, an exact heading winning over partial ones.
function sectionOf(c: Context, path: string | undefined): { note: Note; table: BudgetTable } {
  const v = c.values;
  if (path && !c.notes.some(n => n.path === path)) throw new Refusal(`no budget note '${path}'`);
  const scope = c.notes.filter(n => !path || n.path === path).flatMap(note => note.tables.map(table => ({ note, table })));
  const wanted = fold(v.section!);
  const exact = scope.filter(s => fold(s.table.section) === wanted);
  const matches = exact.length ? exact : scope.filter(s => fold(s.table.section).includes(wanted));
  if (matches.length !== 1) {
    const listed = (matches.length ? matches : scope).map(s => `${s.note.path} > ${s.table.section}`);
    throw new Refusal(`--section '${v.section}' matches ${plural(matches.length, "section")}: ${listed.join(", ")}`);
  }
  return matches[0];
}

const add = (c: Context) => {
  const { values: v, args: [path] } = c;
  if (!v.section || !v.category || !v.amount) throw new Refusal(USAGE);
  const { note, table } = sectionOf(c, path);
  const amount = amountOf(v.amount, "--amount");
  const values = {
    category: v.category, amount, description: v.description ?? "", type: v.type ?? "", frequency: v.frequency ?? "", split: v.split ?? "",
  };
  const edit = edited(addRow(note, table, values), field => `--${field}`, fields => `the table under '${table.section}' has no ${fields.join(", ")} column`);
  const change = c.save(note, edit.text);
  return outcome(c, `Added ${edit.id} '${v.category}': ${c.fmt(amount)}.`, { added: rowOf(change.saved.entries.find(e => e.id === edit.id)!) }, change);
};

const remove = (c: Context) => {
  const [id] = c.args;
  if (!id) throw new Refusal(USAGE);
  const { note, entry } = findEntry(c, id, c.values.category);
  const change = c.save(note, removeEntry(note, entry));
  return outcome(c, `Removed ${id} '${entry.category}' (${c.fmt(entry.amount)} ${entry.frequency}).`, { removed: rowOf(entry) }, change);
};

const renameCategory = (c: Context) => {
  const v = c.values;
  if (!v.from || v.to == null) throw new Refusal(USAGE);
  const from = fold(tidy(v.from));
  const to = tidy(v.to);
  if (!to) throw new Refusal("--to cannot be empty");
  const under = (e: Entry, name: string) => fold(e.category) === name || fold(e.category).startsWith(`${name} > `);
  const matched = c.entries.filter(e => under(e, from));
  if (!matched.length) throw new Refusal(`no category '${v.from}'; list them with \`fin categories\``);
  // By parts, not characters: folding drops marks, so a folded name can be shorter than the one written.
  const renamed = (e: Entry) => [to, ...e.category.split(" > ").slice(from.split(" > ").length)].join(" > ");
  // Every note is rewritten and checked before any is saved, so a refusal leaves them all untouched.
  const changed = c.notes.filter(n => matched.some(e => e.note === n.path)).map(note => ({
    note,
    after: checked(note, matched.filter(e => e.note === note.path)
      .reduce((text, e) => edited(setFields(note, e, { category: renamed(e) }, text), () => "--to", () => "").text, note.text)),
  }));
  changed.forEach(({ note, after }) => c.save(note, after.text));
  const merged = c.entries.some(e => !matched.includes(e) && under(e, fold(to)));
  const kinds = [...new Set(matched.map(e => e.kind))];
  if (v.json) return JSON.stringify({ renamed: matched.map(e => ({ id: e.id, from: e.category })), notes: changed.map(x => x.note.path), kinds, merged });
  return `${v["dry-run"] ? "Not saved (dry run): " : ""}Renamed ${plural(matched.length, "row")} in ${plural(changed.length, "note")}`
    + `${merged ? `, merging into the existing '${to}'` : ""}:\n${lines(matched.map(e => `${e.id}  ${e.category} -> ${renamed(e)}`))}`;
};

const COMMANDS = new Map<string, (c: Context) => string>([
  ["summary", summary], ["entries", entries], ["categories", categories], ["sections", sections],
  ["set", set], ["add", add], ["remove", remove], ["rename-category", renameCategory],
]);

// ---- entry point

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (e) {
    throw new Refusal(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
  }
}

export function main(argv: string[]): string {
  const { values, positionals: [name, ...args] } = parse(argv);
  const command = COMMANDS.get(name ?? "");
  if (!command) throw new Refusal(USAGE);
  const notes = loadNotes(values.dir);
  const save = (note: Note, text: string): Change => {
    const saved = checked(note, text);
    if (!values["dry-run"]) writeFileSync(join(values.dir, note.path), saved.text);
    return { saved, before: notes.flatMap(n => n.entries), after: notes.flatMap(n => (n === note ? saved : n).entries) };
  };
  return command({
    values, args, notes, save,
    entries: notes.flatMap(n => n.entries),
    problems: notes.flatMap(n => n.problems),
    fmt: money(values.currency),
  });
}

if (import.meta.main) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = e instanceof Refusal ? e.code : 1;
  }
}
