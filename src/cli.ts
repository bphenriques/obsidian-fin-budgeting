import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Entry, type Summary, type Table, byCategory, bySection, cellSpans, fold, parse, parseAmount, summarize, tidy, variants } from "./core.ts";

const USAGE = `usage: fin <command> [--dir <folder>] [--currency <ISO code>] [--json]
  summary [--period month|year|both]
  entries [query]
  categories [--period month|year]
  sections
  set <entry> --category <category> [--amount <amount> | --by <difference>] [--to-category <category>]
      [--to-description <text>] [--was <amount>] [--dry-run]
  add [<note>] --under <section> --category <category> --amount <amount>
      [--description <text>] [--type <type>] [--frequency <frequency>] [--split <share>] [--dry-run]
  remove <entry> --category <category> [--was <amount>] [--dry-run]
  rename-category --from <category> --to <name> [--count <rows>] [--dry-run]

<entry> is the path:line id that \`entries\` prints; a section is the heading above a table. Amounts are absolute,
so --amount=-20 sets a refund; --by changes a row by a difference; --to-category and --to-description rename it in
place. rename-category renames a category and everything under it, in every note, merging into an existing name.
--was and --count refuse a change when the row or category changed since it was read. --dry-run checks and
reports a change without saving it. --dir defaults to $FIN_DIR, then the current folder. --json prints results as
JSON for programs, with amounts as plain numbers.

Exit codes: 2 for a usage error, 3 when a change would add problems, 4 when --was or --count no longer hold.`;

const COMMANDS = ["summary", "entries", "categories", "sections", "set", "add", "remove", "rename-category"];

// The exit code tells programs why a change was refused, without reading the message.
class Refusal extends Error {
  code: number;
  constructor(message: string, code = 2) {
    super(message);
    this.code = code;
  }
}
const PROBLEMS = 3;
const CHANGED = 4;

interface Note { path: string; text: string; tables: Table[]; entries: Entry[]; errors: string[] }

function notesIn(dir: string, sub = ""): string[] {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap(d => {
    if (d.name.startsWith(".")) return [];
    const path = sub ? `${sub}/${d.name}` : d.name;
    return d.isDirectory() ? notesIn(dir, path) : d.name.endsWith(".md") ? [path] : [];
  });
}

function load(dir: string, path: string, text = readFileSync(join(dir, path), "utf8")): Note {
  return { path, text, ...parse(text, path) };
}

const fullCategory = (e: Entry) => (e.sub ? `${e.category} > ${e.sub}` : e.category);
const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const tableOf = (note: Note, line: number) => note.tables.find(t => t.headerLine < line && line <= t.end)!;

// The JSON contract for a row: plain numbers and its path:line id, for programs that compose their own text.
const rowOf = (e: Entry) => ({
  id: `${e.source}:${e.line}`, category: fullCategory(e), description: e.description, amount: e.amount,
  frequency: e.frequency, kind: e.kind, split: e.split, monthly: e.monthly, section: e.section,
});

function amountOf(raw: string, what: string): number {
  const value = parseAmount(raw);
  if (Number.isNaN(value)) throw new Refusal(`invalid ${what} '${raw}'`);
  return value;
}

// A value written into a cell must stay inside it: no line breaks, and pipes escaped.
function cellValue(raw: string, what: string): string {
  if (/[\r\n]/.test(raw)) throw new Refusal(`${what} cannot contain line breaks`);
  return raw.trim().replaceAll("|", "\\|");
}

function money(currency: string | undefined): (n: number) => string {
  const f = new Intl.NumberFormat(undefined, currency ? { style: "currency", currency } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n => f.format(n);
}

function totals(cols: Summary[], labels: string[], shared: boolean, fmt: (n: number) => string): string {
  const rows: [string, keyof Summary][] = [
    ["Income", "income"], ["Expenses", "expense"],
    ...(shared ? [["  Personal", "personal"], ["  Shared", "shared"]] as [string, keyof Summary][] : []),
    ["Savings", "savings"], ["Unallocated", "unallocated"],
    ...(shared ? [["To the joint account", "sharedTransfer"]] as [string, keyof Summary][] : []),
    ["Set aside for non-monthly bills", "setAside"],
  ];
  const table = [["", ...labels], ...rows.map(([label, key]) => [label, ...cols.map(c => fmt(c[key]))])];
  const widths = table[0].map((_, k) => Math.max(...table.map(r => r[k].length)));
  return table.map(r => r.map((v, k) => (k === 0 ? v.padEnd(widths[k]) : v.padStart(widths[k]))).join("  ").trimEnd()).join("\n");
}

function warnings(errors: string[], spellings: string[][]): string {
  const out = [
    errors.length && `Problems (these rows are left out):\n${errors.map(e => `  ${e}`).join("\n")}`,
    spellings.length && `Categories spelled more than one way:\n${spellings.map(g => `  ${g.join(" / ")}`).join("\n")}`,
  ].filter(Boolean);
  return out.length ? `\n\n${out.join("\n\n")}` : "";
}

function findEntry(notes: Note[], id: string, category: string | undefined, was: string | undefined) {
  const m = /^(.+):(\d+)$/.exec(id);
  if (!m) throw new Refusal(`entry must be path:line, got '${id}'`);
  const note = notes.find(n => n.path === m[1]);
  const entry = note?.entries.find(e => e.line === Number(m[2]));
  if (!note || !entry) throw new Refusal(`no budget row at ${id}; list them again with \`fin entries\``);
  if (!category || fold(tidy(category)) !== fold(fullCategory(entry))) {
    throw new Refusal(`${id} is '${fullCategory(entry)}'; pass it as --category to confirm`);
  }
  if (was != null && !same(amountOf(was, "--was"), entry.amount)) {
    throw new Refusal(`${id} changed since it was read: it now holds ${entry.amount}`, CHANGED);
  }
  return { note, entry, table: tableOf(note, entry.line) };
}

// Pads a value into a cell's existing width so the table stays aligned; overflow just breaks alignment.
function fit(value: string, width: number, right: boolean): string {
  if (value.length + 2 > width) return ` ${value} `;
  return right ? `${" ".repeat(width - value.length - 1)}${value} ` : ` ${value}${" ".repeat(width - value.length - 1)}`;
}

// Rewrites one cell of a row in place, aligned the way its column's delimiter says.
function setCell(lines: string[], table: Table, line: number, column: string, text: string) {
  const k = table.header.indexOf(column);
  const row = lines[line - 1];
  const cell = cellSpans(row)[k];
  const right = cellSpans(lines[table.headerLine])[k]?.text.endsWith(":") ?? false;
  lines[line - 1] = row.slice(0, cell.start) + fit(text, cell.end - cell.start, right) + row.slice(cell.end);
}

// Written in the table's own style: decimal commas when its amounts already use them.
function amountText(n: number, lines: string[], table: Table): string {
  const column = table.header.indexOf("amount");
  const comma = lines.slice(table.headerLine + 1, table.end).some(l => /,\d{1,2}$/.test(cellSpans(l)[column]?.text ?? ""));
  const text = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return comma ? text.replace(".", ",") : text;
}

// Problems the change creates, compared without their line numbers, which an added or removed row shifts.
function newProblems(before: string[], after: string[]): string[] {
  const where = (e: string) => e.replace(/^(.*?):\d+(?: row \d+)?/, "$1");
  const pool = before.map(where);
  return after.filter(e => {
    const k = pool.indexOf(where(e));
    if (k >= 0) pool.splice(k, 1);
    return k < 0;
  });
}

function check(dir: string, note: Note, lines: string[]): Note {
  const after = load(dir, note.path, lines.join("\n"));
  const fresh = newProblems(note.errors, after.errors);
  if (fresh.length) throw new Refusal(`not saved, the change would add problems:\n${fresh.map(e => `  ${e}`).join("\n")}`, PROBLEMS);
  return after;
}

function write(dir: string, notes: Note[], note: Note, lines: string[], dryRun: boolean) {
  const after = check(dir, note, lines);
  if (!dryRun) writeFileSync(join(dir, note.path), after.text);
  return { saved: after, before: notes.flatMap(n => n.entries), after: notes.flatMap(n => (n === note ? after : n).entries) };
}

function report(json: boolean, dryRun: boolean, done: string, data: object, change: { before: Entry[]; after: Entry[] }, fmt: (n: number) => string): string {
  const [before, after] = [summarize(change.before), summarize(change.after)];
  if (json) return JSON.stringify({ ...data, dryRun, before, after });
  const shared = [...change.before, ...change.after].some(e => e.shared);
  return `${dryRun ? "Not saved (dry run): " : ""}${done}\n\n${totals([before, after], ["Before /mo", "After /mo"], shared, fmt)}`;
}

export function main(argv: string[]): string {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string", default: process.env.FIN_DIR ?? "." },
      currency: { type: "string", default: process.env.FIN_CURRENCY },
      json: { type: "boolean", default: false },
      period: { type: "string" },
      category: { type: "string" },
      amount: { type: "string" },
      by: { type: "string" },
      was: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "to-category": { type: "string" },
      "to-description": { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      count: { type: "string" },
      under: { type: "string" },
      description: { type: "string" },
      type: { type: "string" },
      frequency: { type: "string" },
      split: { type: "string" },
    },
  });
  const [command, ...args] = positionals;
  if (!COMMANDS.includes(command)) throw new Refusal(USAGE);   // before reading the folder
  const { dir, json } = values;
  const dryRun = values["dry-run"];
  const fmt = money(values.currency);
  const notes = notesIn(dir).map(p => load(dir, p)).filter(n => n.tables.length || n.errors.length);
  const entries = notes.flatMap(n => n.entries);
  const errors = notes.flatMap(n => n.errors);

  switch (command) {
    case "summary": {
      const period = values.period ?? "both";
      const months = { month: [1], year: [12], both: [1, 12] }[period];
      if (!months) throw new Refusal("--period must be month, year or both");
      const spellings = variants(entries);
      if (json) return JSON.stringify({ month: summarize(entries), year: summarize(entries, 12), problems: errors, variants: spellings });
      const labels = { month: ["Monthly"], year: ["Yearly"], both: ["Monthly", "Yearly"] }[period]!;
      return totals(months.map(m => summarize(entries, m)), labels, entries.some(e => e.shared), fmt) + warnings(errors, spellings);
    }
    case "entries": {
      const query = fold(args.join(" "));
      const hits = entries.filter(e => fold(`${fullCategory(e)} ${e.description} ${e.source}`).includes(query));
      if (json) return JSON.stringify(hits.map(rowOf));
      if (!hits.length) return `No budget rows match '${args.join(" ")}'.`;
      return hits.map(e => {
        const extra = [e.split != null && `split ${e.split}`, (e.frequency !== "monthly" || e.split != null) && `${fmt(e.monthly)}/mo`].filter(Boolean);
        return `${e.source}:${e.line}  ${fullCategory(e)}${e.description ? ` (${e.description})` : ""}  ${fmt(e.amount)} ${e.frequency} ${e.kind}${extra.length ? `, ${extra.join(", ")}` : ""}`;
      }).join("\n");
    }
    case "categories": {
      const months = { month: 1, year: 12 }[values.period ?? "month"];
      if (!months) throw new Refusal("--period must be month or year");
      const kinds = byCategory(entries, months);
      if (json) return JSON.stringify(kinds);
      return Object.entries(kinds).filter(([, gs]) => gs.length).map(([kind, gs]) => [
        `${kind[0].toUpperCase()}${kind.slice(1)}`,
        ...gs.flatMap(g => [`  ${g.name}  ${fmt(g.amount)} (${plural(g.rows, "row")})`,
          ...g.items.filter(i => i.name).map(i => `    ${i.name}  ${fmt(i.amount)}`)]),
      ].join("\n")).join("\n\n");
    }
    case "sections": {
      const totalsOf = bySection(entries);
      const found = notes.flatMap(n => n.tables.map(t => {
        const total = totalsOf.find(s => s.source === n.path && s.name === t.section);
        return { note: n.path, heading: t.section, amount: total?.amount ?? 0, rows: total?.rows ?? 0 };
      }));
      return json ? JSON.stringify(found) : found.map(s => `${s.note} > ${s.heading}  ${fmt(s.amount)}/mo (${plural(s.rows, "row")})`).join("\n");
    }
    case "set": {
      const [id] = args;
      const renames = { category: values["to-category"], description: values["to-description"] };
      const amounts = [values.amount, values.by].filter(v => v != null).length;
      if (!id || amounts > 1 || (!amounts && renames.category == null && renames.description == null)) throw new Refusal(USAGE);
      const { note, entry, table } = findEntry(notes, id, values.category, values.was);
      const value = values.amount != null ? amountOf(values.amount, "--amount")
        : values.by != null ? entry.amount + amountOf(values.by.replace(/^\+/, ""), "--by") : entry.amount;
      const lines = note.text.split("\n");
      const cells: Record<string, string> = {};
      if (amounts) cells.amount = amountText(value, lines, table);
      for (const [column, raw] of Object.entries(renames)) if (raw != null) cells[column] = cellValue(raw, `--to-${column}`);
      for (const [column, text] of Object.entries(cells)) {
        if (!table.header.includes(column)) throw new Refusal(`the table holding ${id} has no ${column} column`);
        setCell(lines, table, entry.line, column, text);
      }
      const change = write(dir, notes, note, lines, dryRun);
      const updated = change.saved.entries.find(e => e.line === entry.line)!;
      const what = [
        renames.category != null && `category -> '${fullCategory(updated)}'`,
        renames.description != null && `description -> '${updated.description}'`,
        amounts && `${fmt(entry.amount)} -> ${fmt(value)} ${entry.frequency}`,
      ].filter(Boolean).join(", ");
      return report(json, dryRun, `Set ${id} '${fullCategory(entry)}': ${what}.`, { set: rowOf(updated), previous: rowOf(entry) }, change, fmt);
    }
    case "add": {
      const [path] = args;
      if (!values.under || !values.category || !values.amount) throw new Refusal(USAGE);
      if (path && !notes.some(n => n.path === path)) throw new Refusal(`no budget note '${path}'`);
      const scope = notes.filter(n => !path || n.path === path).flatMap(note => note.tables.map(table => ({ note, table })));
      const under = fold(values.under);
      const exact = scope.filter(s => fold(s.table.section) === under);
      const matches = exact.length ? exact : scope.filter(s => fold(s.table.section).includes(under));
      if (matches.length !== 1) {
        const listed = (matches.length ? matches : scope).map(s => `${s.note.path} > ${s.table.section}`);
        throw new Refusal(`--under '${values.under}' matches ${plural(matches.length, "section")}: ${listed.join(", ")}`);
      }
      const [{ note, table }] = matches;
      const lines = note.text.split("\n");
      const amount = amountOf(values.amount, "--amount");
      const fields: Record<string, string> = {
        category: cellValue(values.category, "--category"), amount: amountText(amount, lines, table),
        description: cellValue(values.description ?? "", "--description"), type: cellValue(values.type ?? "", "--type"),
        frequency: cellValue(values.frequency ?? "", "--frequency"), split: cellValue(values.split ?? "", "--split"),
      };
      // A value the table has no column for is fine when it is that table's marker default anyway.
      const isDefault = (f: string) => (f === "split" ? same(parseAmount(fields[f]), parseAmount(table.defaults[f] ?? ""))
        : fold(fields[f]) === fold(table.defaults[f] ?? ""));
      const missing = Object.keys(fields).filter(f => fields[f] && !table.header.includes(f) && !isDefault(f));
      if (missing.length) throw new Refusal(`the table under '${table.section}' has no ${missing.join(", ")} column`);
      const delimiter = cellSpans(lines[table.headerLine]);
      const cells = table.header.map((h, k) => {
        const d = delimiter[k];
        return fit(fields[h] ?? "", d ? d.end - d.start : 0, d?.text.endsWith(":") ?? false);
      });
      const eol = lines[table.end - 1].endsWith("\r") ? "\r" : "";
      lines.splice(table.end, 0, `|${cells.join("|")}|${eol}`);
      const change = write(dir, notes, note, lines, dryRun);
      return report(json, dryRun, `Added ${note.path}:${table.end + 1} '${values.category}': ${fmt(amount)}.`,
        { added: rowOf(change.saved.entries.find(e => e.line === table.end + 1)!) }, change, fmt);
    }
    case "remove": {
      const [id] = args;
      if (!id) throw new Refusal(USAGE);
      const { note, entry } = findEntry(notes, id, values.category, values.was);
      const lines = note.text.split("\n");
      lines.splice(entry.line - 1, 1);
      const change = write(dir, notes, note, lines, dryRun);
      return report(json, dryRun, `Removed ${id} '${fullCategory(entry)}' (${fmt(entry.amount)} ${entry.frequency}).`, { removed: rowOf(entry) }, change, fmt);
    }
    case "rename-category": {
      if (!values.from || values.to == null) throw new Refusal(USAGE);
      if (values.count != null && !/^\d+$/.test(values.count)) throw new Refusal(`--count must be a number of rows, got '${values.count}'`);
      const from = fold(tidy(values.from));
      const to = tidy(values.to);
      if (!to) throw new Refusal("--to cannot be empty");
      const under = (e: Entry, name: string) => fold(fullCategory(e)) === name || fold(fullCategory(e)).startsWith(`${name} > `);
      const matched = entries.filter(e => under(e, from));
      if (!matched.length) throw new Refusal(`no category '${values.from}'; list them with \`fin categories\``);
      if (values.count != null && Number(values.count) !== matched.length) {
        throw new Refusal(`'${values.from}' changed since it was read: it now has ${plural(matched.length, "row")}`, CHANGED);
      }
      // By parts, not characters: folding drops marks, so a folded name can be shorter than the one written.
      const depth = from.split(" > ").length;
      const renamed = (e: Entry) => [to, ...fullCategory(e).split(" > ").slice(depth)].join(" > ");
      // Every note is rewritten and checked before any is saved, so a refusal leaves them all untouched.
      const changed = notes.filter(n => matched.some(e => e.source === n.path)).map(note => {
        const lines = note.text.split("\n");
        for (const e of matched.filter(m => m.source === note.path)) setCell(lines, tableOf(note, e.line), e.line, "category", cellValue(renamed(e), "--to"));
        return { note, after: check(dir, note, lines) };
      });
      if (!dryRun) for (const { note, after } of changed) writeFileSync(join(dir, note.path), after.text);
      const merged = entries.some(e => !matched.includes(e) && under(e, fold(to)));
      const kinds = [...new Set(matched.map(e => e.kind))];
      const rows = matched.map(e => ({ id: `${e.source}:${e.line}`, from: fullCategory(e), to: renamed(e) }));
      if (json) return JSON.stringify({ renamed: rows, notes: changed.map(c => c.note.path), kinds, merged, dryRun });
      return `${dryRun ? "Not saved (dry run): " : ""}Renamed ${plural(rows.length, "row")} in ${plural(changed.length, "note")}`
        + `${merged ? `, merging into the existing '${to}'` : ""}:\n${rows.map(r => `  ${r.id}  ${r.from} -> ${r.to}`).join("\n")}`;
    }
  }
  throw new Refusal(USAGE);
}

if (import.meta.main) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = e instanceof Refusal ? e.code : 1;
  }
}
