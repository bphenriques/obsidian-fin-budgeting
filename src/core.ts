export type Kind = "income" | "expense" | "savings";
export type Frequency = "monthly" | "quarterly" | "yearly";

export interface Entry {
  kind: Kind;
  category: string;
  sub: string;
  description: string;
  monthly: number;
  shared: boolean;
}

export interface Budget {
  entries: Entry[];
  errors: string[];
  tables: number;
}

export interface Group {
  name: string;
  amount: number;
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
  expenses: Group[];
  savingsGroups: Group[];
}

const MONTHS: Record<Frequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };
const KINDS = new Set<string>(["income", "expense", "savings"]);
const MARKER_KEYS = new Set(["type", "frequency", "split"]);
const MARKER_RE = /^\s*<!--\s*fin:budget((?:\s+\S+=\S+)*)\s*-->\s*$/i;
const DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const NEAR_MISS = ["type", "frequency", "split"];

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

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; }
    else if (s[i] === "|") { out.push(cur); cur = ""; }
    else cur += s[i];
  }
  out.push(cur);
  return out.map(c => c.trim().replaceAll("**", ""));
}

export function parse(text: string, source: string): Budget {
  const lines = text.split("\n");
  const entries: Entry[] = [];
  const errors: string[] = [];
  let tables = 0;

  for (let i = 0; i < lines.length; i++) {
    const marker = MARKER_RE.exec(lines[i]);
    const at = `${source}:${i + 1}`;
    if (!marker) {
      // A typo in a marker would otherwise drop its whole table from the totals without a word.
      if (/^\s*<!--.*fin:budget/i.test(lines[i])) errors.push(`${at}: malformed marker, expected <!-- fin:budget key=value ... -->`);
      continue;
    }

    const defaults: Record<string, string> = {};
    for (const kv of marker[1].trim().split(/\s+/).filter(Boolean)) {
      const [key, value] = kv.split("=", 2);
      if (MARKER_KEYS.has(key.toLowerCase())) defaults[key.toLowerCase()] = value;
      else errors.push(`${at}: unknown marker key '${key}' (expected type, frequency or split)`);
    }

    let j = i + 1;
    while (j < lines.length && lines[j].trim() === "") j++;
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
    tables++;

    const header = cells(table[0]).map(h => h.toLowerCase());
    for (const col of ["category", "amount"]) {
      if (!header.includes(col) && !(col in defaults)) errors.push(`${at}: missing column '${col}'`);
    }
    // Other columns are free-form notes, but a near-miss of a known one would be silently ignored
    // (a "Freq" column would count yearly amounts as monthly).
    for (const col of header) {
      const known = NEAR_MISS.find(k => col !== k && col.startsWith(k.slice(0, 4)));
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

      const [top, ...rest] = category.split(">").map(s => s.trim());
      entries.push({
        kind: kind as Kind,
        category: top,
        sub: rest.join(" > "),
        description: rec.description ?? "",
        monthly: (amount / MONTHS[frequency]) * (split ?? 1),
        shared: split != null,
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

const byAmount = (a: { amount: number }, b: { amount: number }) => b.amount - a.amount;

function groups(entries: Entry[], total: (es: Entry[]) => number): Group[] {
  return [...groupBy(entries, e => e.category)].map(([name, es]) => ({
    name,
    amount: total(es),
    items: [...groupBy(es, e => e.sub)].map(([sub, xs]) => ({ name: sub, amount: total(xs) })).sort(byAmount),
  })).sort(byAmount);
}

// `months` scales the monthly view: 1 for a month, 12 for a year.
export function summarize(entries: Entry[], months = 1): Summary {
  const total = (es: Entry[]) => es.reduce((s, e) => s + e.monthly, 0) * months;
  const of = (kind: Kind) => entries.filter(e => e.kind === kind);
  const expense = of("expense");
  const savings = of("savings");
  const [income, expenseTotal, savingsTotal] = [total(of("income")), total(expense), total(savings)];
  const shared = total(expense.filter(e => e.shared));
  return {
    income,
    expense: expenseTotal,
    savings: savingsTotal,
    personal: expenseTotal - shared,
    shared,
    sharedTransfer: total([...expense, ...savings].filter(e => e.shared)),
    unallocated: income - expenseTotal - savingsTotal,
    expenses: groups(expense, total),
    savingsGroups: groups(savings, total),
  };
}
