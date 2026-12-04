import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Entry, type Summary, type Table, cellSpans, monthlyOf, parse, parseAmount, summarize } from "./core.ts";

const USAGE = `usage: fin <command> [--dir <folder>] [--currency <ISO code>] [--json]
  summary [--period month|year|both] [--adjust <entry>=<amount|+delta|-delta>]...
  entries [query]
  set <entry> <amount> --category <category>
  add <note> --under <heading> --category <category> --amount <amount>
      [--description <text>] [--type <type>] [--frequency <frequency>] [--split <share>]
  remove <entry> --category <category>

<entry> is the path:line id that \`entries\` prints. --dir defaults to $FIN_DIR, then the current folder.
--json prints the same results as JSON for programs, with amounts as plain numbers.`;

class Usage extends Error {}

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

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const fullCategory = (e: Entry) => (e.sub ? `${e.category} > ${e.sub}` : e.category);

// The JSON contract: plain numbers and row ids, for programs that compose their own text.
const figures = (s: Summary) => ({
  income: s.income, expense: s.expense, savings: s.savings, personal: s.personal,
  shared: s.shared, sharedTransfer: s.sharedTransfer, unallocated: s.unallocated,
});
const rowOf = (e: Entry) => ({
  id: `${e.source}:${e.line}`, category: fullCategory(e), description: e.description, amount: e.amount,
  frequency: e.frequency, kind: e.kind, split: e.split, monthly: e.monthly,
});

function signed(raw: string, current: number): number {
  const delta = /^[+-]/.test(raw);
  const value = parseAmount(delta ? raw.slice(1) : raw);
  if (Number.isNaN(value)) throw new Usage(`invalid amount '${raw}'`);
  return delta ? current + (raw[0] === "-" ? -value : value) : value;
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
    ...(shared ? [["Shared transfer", "sharedTransfer"]] as [string, keyof Summary][] : []),
  ];
  const table = [["", ...labels], ...rows.map(([label, key]) => [label, ...cols.map(c => fmt(c[key] as number))])];
  const widths = table[0].map((_, k) => Math.max(...table.map(r => r[k].length)));
  return table.map(r => r.map((v, k) => (k === 0 ? v.padEnd(widths[k]) : v.padStart(widths[k]))).join("  ").trimEnd()).join("\n");
}

function problems(errors: string[]): string {
  return errors.length ? `\n\nProblems (these rows are left out):\n${errors.map(e => `  ${e}`).join("\n")}` : "";
}

function findEntry(notes: Note[], id: string, category: string | undefined): { note: Note; entry: Entry; table: Table } {
  const m = /^(.+):(\d+)$/.exec(id);
  if (!m) throw new Usage(`entry must be path:line, got '${id}'`);
  const note = notes.find(n => n.path === m[1]);
  const entry = note?.entries.find(e => e.line === Number(m[2]));
  if (!note || !entry) throw new Usage(`no budget row at ${id}; list them again with \`fin entries\``);
  if (!category || fold(category) !== fold(fullCategory(entry))) {
    throw new Usage(`${id} is '${fullCategory(entry)}'; pass it as --category to confirm`);
  }
  return { note, entry, table: note.tables.find(t => t.headerLine < entry.line && entry.line <= t.end)! };
}

// Pads a value into a cell's existing width so the table stays aligned; overflow just breaks alignment.
function fit(value: string, width: number, right: boolean): string {
  if (value.length + 2 > width) return ` ${value} `;
  return right ? `${" ".repeat(width - value.length - 1)}${value} ` : ` ${value}${" ".repeat(width - value.length - 1)}`;
}

function amountText(n: number, lines: string[], table: Table): string {
  const column = table.header.indexOf("amount");
  const comma = lines.slice(table.headerLine + 1, table.end).some(l => cellSpans(l)[column]?.text.includes(","));
  const text = Number.isInteger(n) ? String(n) : n.toFixed(2);
  return comma ? text.replace(".", ",") : text;
}

function compare(before: Entry[], after: Entry[], labels: string[], fmt: (n: number) => string): string {
  return totals([summarize(before), summarize(after)], labels, [...before, ...after].some(e => e.shared), fmt);
}

function write(dir: string, notes: Note[], note: Note, lines: string[]) {
  const after = load(dir, note.path, lines.join("\n"));
  const fresh = after.errors.filter(e => !note.errors.includes(e));
  if (fresh.length) throw new Usage(`not saved, the change would add problems:\n${fresh.map(e => `  ${e}`).join("\n")}`);
  writeFileSync(join(dir, note.path), after.text);
  return { saved: after, before: notes.flatMap(n => n.entries), after: notes.flatMap(n => (n === note ? after : n).entries) };
}

function report(json: boolean, done: string, data: object, change: { before: Entry[]; after: Entry[] }, fmt: (n: number) => string): string {
  return json
    ? JSON.stringify({ ...data, before: figures(summarize(change.before)), after: figures(summarize(change.after)) })
    : `${done}\n\n${compare(change.before, change.after, ["Before /mo", "After /mo"], fmt)}`;
}

export function main(argv: string[]): string {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: "string", default: process.env.FIN_DIR ?? "." },
      currency: { type: "string", default: process.env.FIN_CURRENCY },
      period: { type: "string", default: "both" },
      adjust: { type: "string", multiple: true, default: [] },
      category: { type: "string" },
      under: { type: "string" },
      amount: { type: "string" },
      description: { type: "string" },
      type: { type: "string" },
      frequency: { type: "string" },
      split: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [command, ...args] = positionals;
  const dir = values.dir;
  const fmt = money(values.currency);
  const json = values.json;
  const notes = notesIn(dir).map(p => load(dir, p)).filter(n => n.tables.length || n.errors.length);
  const entries = notes.flatMap(n => n.entries);
  const errors = notes.flatMap(n => n.errors);

  switch (command) {
    case "summary": {
      if (values.adjust.length) {
        const changed = entries.map(e => ({ ...e }));
        const lines = values.adjust.map(spec => {
          const eq = spec.lastIndexOf("=");
          if (eq < 0) throw new Usage(`--adjust must be <entry>=<amount>, got '${spec}'`);
          const id = spec.slice(0, eq);
          const target = changed.find(e => `${e.source}:${e.line}` === id);
          if (!target) throw new Usage(`no budget row at ${id}`);
          const before = target.amount, row = rowOf(target);
          target.amount = signed(spec.slice(eq + 1), before);
          target.monthly = monthlyOf(target.amount, target.frequency, target.split);
          return { row, amount: target.amount, text: `  ${id} '${fullCategory(target)}': ${fmt(before)} -> ${fmt(target.amount)} ${target.frequency}` };
        });
        if (json) {
          return JSON.stringify({ changes: lines.map(({ row, amount }) => ({ row, amount })), now: figures(summarize(entries)), next: figures(summarize(changed)), problems: errors });
        }
        return `What if (nothing saved):\n${lines.map(l => l.text).join("\n")}\n\n${compare(entries, changed, ["Now /mo", "With change /mo"], fmt)}${problems(errors)}`;
      }
      const months = { month: [1], year: [12], both: [1, 12] }[values.period];
      if (!months) throw new Usage("--period must be month, year or both");
      if (json) return JSON.stringify({ month: figures(summarize(entries)), year: figures(summarize(entries, 12)), problems: errors });
      const labels = { month: ["Monthly"], year: ["Yearly"], both: ["Monthly", "Yearly"] }[values.period]!;
      return totals(months.map(m => summarize(entries, m)), labels, entries.some(e => e.shared), fmt) + problems(errors);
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
    case "set": {
      const [id, raw] = args;
      if (!id || !raw) throw new Usage(USAGE);
      const { note, entry, table } = findEntry(notes, id, values.category);
      const column = table.header.indexOf("amount");
      if (column < 0) throw new Usage(`${id} takes its amount from the marker; edit the marker instead`);
      const lines = note.text.split("\n");
      const value = signed(raw, entry.amount);
      const cell = cellSpans(lines[entry.line - 1])[column];
      const right = cellSpans(lines[table.headerLine])[column]?.text.endsWith(":") ?? false;
      const row = lines[entry.line - 1];
      lines[entry.line - 1] = row.slice(0, cell.start) + fit(amountText(value, lines, table), cell.end - cell.start, right) + row.slice(cell.end);
      const change = write(dir, notes, note, lines);
      return report(json, `Set ${id} '${fullCategory(entry)}': ${fmt(entry.amount)} -> ${fmt(value)} ${entry.frequency}.`,
        { set: rowOf(change.saved.entries.find(e => e.line === entry.line)!), from: entry.amount }, change, fmt);
    }
    case "add": {
      const [path] = args;
      if (!path || !values.under || !values.category || !values.amount) throw new Usage(USAGE);
      const note = notes.find(n => n.path === path);
      if (!note) throw new Usage(`no budget note '${path}'`);
      const lines = note.text.split("\n");
      const headings = lines.flatMap((l, k) => (/^#{1,6}\s/.test(l) ? [k + 1] : []));
      const matches = headings.filter(h => fold(lines[h - 1]).includes(fold(values.under!)));
      if (matches.length !== 1) {
        throw new Usage(`--under '${values.under}' matches ${matches.length} headings in ${path}: ${headings.map(h => lines[h - 1].replace(/^#+\s*/, "")).join(", ")}`);
      }
      const next = headings.find(h => h > matches[0]) ?? Infinity;
      const table = note.tables.find(t => t.line > matches[0] && t.line < next);
      if (!table) throw new Usage(`no budget table under '${lines[matches[0] - 1]}'`);
      const amount = signed(values.amount, 0);
      const fields: Record<string, string> = {
        category: values.category, amount: amountText(amount, lines, table), description: values.description ?? "",
        type: values.type ?? "", frequency: values.frequency ?? "", split: values.split ?? "",
      };
      const missing = Object.keys(fields).filter(f => fields[f] && !table.header.includes(f));
      if (missing.length) throw new Usage(`the table under '${lines[matches[0] - 1]}' has no ${missing.join(", ")} column`);
      const delimiter = cellSpans(lines[table.headerLine]);
      const row = `|${table.header.map((h, k) => fit(fields[h] ?? "", delimiter[k].end - delimiter[k].start, delimiter[k].text.endsWith(":"))).join("|")}|`;
      lines.splice(table.end, 0, row);
      const change = write(dir, notes, note, lines);
      return report(json, `Added ${path}:${table.end + 1} '${values.category}': ${fmt(amount)}.`,
        { added: rowOf(change.saved.entries.find(e => e.line === table.end + 1)!) }, change, fmt);
    }
    case "remove": {
      const [id] = args;
      if (!id) throw new Usage(USAGE);
      const { note, entry } = findEntry(notes, id, values.category);
      const lines = note.text.split("\n");
      lines.splice(entry.line - 1, 1);
      const change = write(dir, notes, note, lines);
      return report(json, `Removed ${id} '${fullCategory(entry)}' (${fmt(entry.amount)} ${entry.frequency}).`, { removed: rowOf(entry) }, change, fmt);
    }
    default:
      throw new Usage(USAGE);
  }
}

if (import.meta.main) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = e instanceof Usage ? 2 : 1;
  }
}
