export type Kind = "income" | "expense" | "savings";
export type Frequency = "monthly" | "quarterly" | "yearly";

export interface Entry {
  kind: Kind;
  category: string;
  sub: string;
  description: string;
  amount: number;
  frequency: Frequency;
  split: number | null;
  monthly: number;
  note: string;
  line: number;
  section: string;
}

// Line numbers are 1-based; `end` is the table's last row.
export interface Table {
  headerLine: number;
  end: number;
  header: string[];
  defaults: Record<string, string>;
  // The heading above it, " (2)" for a second table under that heading, or the note's name above any heading.
  section: string;
}

export interface Budget {
  entries: Entry[];
  errors: string[];
  tables: Table[];
}

export interface Group {
  name: string;
  amount: number;
  rows: number;
  items: { name: string; amount: number }[];
}

export interface Summary {
  income: number;
  expense: number;
  savings: number;
  personal: number;
  shared: number;
  sharedTransfer: number;
  unallocated: number;
  // What non-monthly bills come to per period: the amount to put aside for them.
  setAside: number;
}

export interface SectionTotal {
  section: string;
  note: string;
  amount: number;
  rows: number;
}

const MONTHS: Record<Frequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };
const KINDS = new Set<string>(["income", "expense", "savings"]);
const MARKER_KEYS = ["type", "frequency", "split"];
const MARKER_RE = /^\s*<!--\s*fin:budget((?:\s+\S+=\S+)*)\s*-->\s*$/i;
const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

// Accepts 1234.5, 1234,5, 1.234,56, 1,234.56, 1 234 and currency symbols. A single separator followed by
// exactly three digits (1.234, 1,234) is ambiguous between decimals and grouping, so it is rejected.
export function parseAmount(raw: string): number {
  const s = raw.replace(/[\s\p{Sc}]/gu, "");
  const m = /^(-?)(\d[\d.,]*)$/.exec(s);
  if (!m) return NaN;
  const [, sign, body] = m;
  const last = Math.max(body.lastIndexOf("."), body.lastIndexOf(","));
  if (last < 0) return Number(s);

  const sep = body[last];
  const other = sep === "." ? "," : ".";
  const hasOther = body.includes(other);
  const decimal = hasOther || body.split(sep).length === 2;
  const int = decimal ? body.slice(0, last) : body;
  const frac = decimal ? body.slice(last + 1) : "";
  if (decimal && !/^\d+$/.test(frac)) return NaN;
  if (decimal && !hasOther && frac.length === 3 && /^[1-9]\d{0,2}$/.test(int)) return NaN;

  const groups = int.split(decimal ? other : sep);
  const grouped = groups.length === 1 || (/^\d{1,3}$/.test(groups[0]) && groups.slice(1).every(g => /^\d{3}$/.test(g)));
  if (!grouped) return NaN;
  return Number(sign + groups.join("") + (frac ? "." + frac : ""));
}

// Names compared without case, accents or emoji variation selectors, and with " > " between parts.
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export const tidy = (s: string) => s.split(">").map(p => p.trim()).filter(Boolean).join(" > ");
export const fullCategory = (e: Entry) => (e.sub ? `${e.category} > ${e.sub}` : e.category);
export const noteName = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/, "");

export function monthlyOf(amount: number, frequency: Frequency, split: number | null): number {
  return (amount / MONTHS[frequency]) * (split ?? 1);
}

// A cell's raw span between its pipes, so an edit can rewrite one cell and keep the row's alignment.
export interface Cell {
  start: number;
  end: number;
  text: string;
}

export function cellSpans(line: string): Cell[] {
  const bounds: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && line[i + 1] === "|") i++;
    else if (line[i] === "|") bounds.push(i);
  }
  const first = line.search(/\S/);
  const last = line.trimEnd().length - 1;
  if (bounds[0] !== first) bounds.unshift(first - 1);
  if (bounds[bounds.length - 1] !== last) bounds.push(last + 1);
  return bounds.slice(1).map((end, k) => {
    const start = bounds[k] + 1;
    return { start, end, text: line.slice(start, end).trim().replaceAll("\\|", "|").replaceAll("**", "") };
  });
}

const cells = (line: string) => cellSpans(line).map(c => c.text);

// Whether line i starts a budget-shaped table with no marker (well formed or not) above it.
function unmarked(lines: string[], i: number): boolean {
  const isRow = (k: number) => lines[k]?.trim().startsWith("|") ?? false;
  if (!isRow(i) || isRow(i - 1) || !DELIMITER_RE.test(lines[i + 1] ?? "")) return false;
  const header = cells(lines[i]).map(h => h.toLowerCase());
  if (!header.includes("category") || !header.includes("amount")) return false;
  let k = i - 1;
  while (k >= 0 && lines[k].trim() === "") k--;
  return !(k >= 0 && /^\s*<!--.*fin:budget/i.test(lines[k]));
}

export function parse(text: string, note: string): Budget {
  const lines = text.split("\n");
  const entries: Entry[] = [];
  const errors: string[] = [];
  const tables: Table[] = [];
  let heading = noteName(note);
  const seen = new Map<string, number>();
  let fenced = false;

  for (let i = 0; i < lines.length; i++) {
    // A marker in a code block is an example, not a table.
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    if (fenced) continue;
    if (/^#{1,6}\s/.test(lines[i])) heading = lines[i].replace(/^#+\s*/, "").trim();
    const marker = MARKER_RE.exec(lines[i]);
    const at = `${note}:${i + 1}`;
    if (!marker) {
      // A typo in a marker would otherwise drop its whole table from the totals without a word.
      if (/^\s*<!--.*fin:budget/i.test(lines[i])) errors.push(`${at}: malformed marker, expected <!-- fin:budget key=value ... -->`);
      // So does a lost marker, and leaving expenses out flatters the totals.
      else if (unmarked(lines, i)) errors.push(`${at}: a table with Category and Amount columns has no <!-- fin:budget --> marker, so its rows are not counted`);
      continue;
    }

    const defaults: Record<string, string> = {};
    for (const kv of marker[1].trim().split(/\s+/).filter(Boolean)) {
      const [key, value] = kv.split("=", 2);
      if (MARKER_KEYS.includes(key.toLowerCase())) defaults[key.toLowerCase()] = value;
      else errors.push(`${at}: unknown marker key '${key}' (expected type, frequency or split)`);
    }

    let j = i + 1;
    while (j < lines.length && lines[j].trim() === "") j++;
    const tableStart = j;
    const table: string[] = [];
    while (j < lines.length && lines[j].trim().startsWith("|")) table.push(lines[j++]);
    if (table.length < 2) {
      errors.push(`${at}: marker is not followed by a table`);
      continue;
    }
    if (!DELIMITER_RE.test(table[1])) {
      errors.push(`${at}: the table's second line must be the | --- | delimiter row`);
      continue;
    }
    const header = cells(table[0]).map(h => h.toLowerCase());
    const nth = (seen.get(heading) ?? 0) + 1;
    seen.set(heading, nth);
    const section = nth > 1 ? `${heading} (${nth})` : heading;
    tables.push({ headerLine: tableStart + 1, end: tableStart + table.length, header, defaults, section });
    for (const col of ["category", "amount"]) {
      if (!header.includes(col)) errors.push(`${at}: missing column '${col}'`);
    }
    // A near-miss of a known column would be silently ignored: "Freq" would count yearly amounts as monthly.
    for (const col of header) {
      const known = MARKER_KEYS.find(k => col !== k && col.startsWith(k.slice(0, 4)));
      if (known) errors.push(`${at}: unknown column '${col}', use '${known}'`);
    }

    table.slice(2).forEach((line, r) => {
      const row = cells(line);
      const loc = `${at} row ${r + 1}`;
      if (row.length !== header.length) {
        errors.push(`${loc}: ${row.length} cells, header has ${header.length}`);
        return;
      }
      const rec: Record<string, string> = { ...defaults };
      header.forEach((h, k) => { if (row[k] !== "") rec[h] = row[k]; });

      const category = rec.category ?? "";
      const ctx = category ? `${loc} '${category}'` : loc;
      const amount = parseAmount(rec.amount ?? "");
      const kind = (rec.type ?? "").toLowerCase();
      const frequency = (rec.frequency ?? "").toLowerCase() as Frequency;
      const split = rec.split == null ? null : parseAmount(rec.split);

      const rowErrors = [
        !category && "missing category",
        Number.isNaN(amount) && `invalid or ambiguous amount '${rec.amount ?? ""}'`,
        !KINDS.has(kind) && `type must be income, expense or savings, got '${rec.type ?? ""}'`,
        !(frequency in MONTHS) && `frequency must be monthly, quarterly or yearly, got '${rec.frequency ?? ""}'`,
        split != null && !(split >= 0 && split <= 1) && `split must be between 0 and 1, got '${rec.split}'`,
        split != null && kind === "income" && "split does not apply to income",
      ].filter((e): e is string => typeof e === "string");
      if (rowErrors.length) {
        errors.push(...rowErrors.map(e => `${ctx}: ${e}`));
        return;
      }

      const [top, ...rest] = tidy(category).split(" > ");
      entries.push({
        kind: kind as Kind,
        category: top,
        sub: rest.join(" > "),
        description: rec.description ?? "",
        amount,
        frequency,
        split,
        monthly: monthlyOf(amount, frequency, split),
        note,
        line: tableStart + 3 + r,
        section,
      });
    });
  }
  return { entries, errors, tables };
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const group = out.get(k);
    if (group) group.push(x);
    else out.set(k, [x]);
  }
  return out;
}

const sum = (es: Entry[], months: number) => es.reduce((s, e) => s + e.monthly, 0) * months;
const byAmount = (a: { amount: number }, b: { amount: number }) => b.amount - a.amount;

function groups(entries: Entry[], total: (es: Entry[]) => number): Group[] {
  return [...groupBy(entries, e => e.category)].map(([name, es]) => ({
    name,
    amount: total(es),
    rows: es.length,
    items: [...groupBy(es, e => e.sub)].map(([sub, xs]) => ({ name: sub, amount: total(xs) })).sort(byAmount),
  })).sort(byAmount);
}

export function byCategory(entries: Entry[], months = 1): Record<Kind, Group[]> {
  const total = (es: Entry[]) => sum(es, months);
  const of = (kind: Kind) => groups(entries.filter(e => e.kind === kind), total);
  return { income: of("income"), expense: of("expense"), savings: of("savings") };
}

export function bySection(entries: Entry[], months = 1): SectionTotal[] {
  return [...groupBy(entries, e => `${e.note}\n${e.section}`).values()].map(es => ({
    section: es[0].section, note: es[0].note, amount: sum(es, months), rows: es.length,
  }));
}

// Category names that differ only by case or accents, which would otherwise split one category in two.
export function variants(entries: Entry[]): string[][] {
  const names = [...new Set(entries.map(fullCategory))];
  return [...groupBy(names, fold).values()].filter(g => g.length > 1);
}

// `months` scales the monthly view: 1 for a month, 12 for a year.
export function summarize(entries: Entry[], months = 1): Summary {
  const total = (es: Entry[]) => sum(es, months);
  const of = (kind: Kind) => entries.filter(e => e.kind === kind);
  const expense = of("expense");
  const savings = of("savings");
  const [income, expenseTotal, savingsTotal] = [total(of("income")), total(expense), total(savings)];
  const shared = total(expense.filter(e => e.split != null));
  return {
    income,
    expense: expenseTotal,
    savings: savingsTotal,
    personal: expenseTotal - shared,
    shared,
    sharedTransfer: total([...expense, ...savings].filter(e => e.split != null)),
    unallocated: income - expenseTotal - savingsTotal,
    setAside: total(expense.filter(e => e.frequency !== "monthly")),
  };
}
