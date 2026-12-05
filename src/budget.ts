// The budget's data and rules, independent of how notes store them.

export type Kind = "income" | "expense" | "savings";
export type Frequency = "monthly" | "quarterly" | "yearly";

export interface Row {
  kind: Kind;
  category: string;   // "Parent > Child"
  description: string;
  amount: number;
  frequency: Frequency;
  split: number | null;   // the user's share of a shared cost
}

// A row and where the user keeps it. `id` is opaque outside the store that made it.
export interface Entry extends Row {
  id: string;
  note: string;
  section: string;
}

// A row as written: field name to text, defaults already applied.
export type Written = { [field: string]: string | undefined };

const MONTHS: { [f in Frequency]: number } = { monthly: 1, quarterly: 3, yearly: 12 };
const KINDS: Kind[] = ["income", "expense", "savings"];

type Read<T> = { value: T } | { problem: string };
const ok = <T>(value: T): Read<T> => ({ value });
const bad = (problem: string): Read<never> => ({ problem });

interface Field<T> {
  name: string;            // the column, and the marker key when `defaults` is set
  required?: boolean;
  defaults?: boolean;      // a marker may set it for a whole table
  read: (raw: string | undefined) => Read<T>;
}
const oneOf = <T extends string>(values: T[], name: string) => (raw: string | undefined): Read<T> => {
  const value = (raw ?? "").toLowerCase() as T;
  return values.includes(value) ? ok(value) : bad(`${name} must be ${list(values)}, got '${raw ?? ""}'`);
};
const list = (xs: string[]) => `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;

// Every field a row has, in the order its problems are reported. The type requires one for each.
const FIELDS: { [K in keyof Row]: Field<Row[K]> } = {
  category: { name: "category", required: true, read: raw => (raw ? ok(tidy(raw)) : bad("missing category")) },
  description: { name: "description", read: raw => ok(raw ?? "") },
  amount: {
    name: "amount", required: true,
    read: raw => {
      const n = parseAmount(raw ?? "");
      return Number.isNaN(n) ? bad(`invalid or ambiguous amount '${raw ?? ""}'`) : ok(n);
    },
  },
  kind: { name: "type", defaults: true, read: oneOf(KINDS, "type") },
  frequency: { name: "frequency", defaults: true, read: oneOf(Object.keys(MONTHS) as Frequency[], "frequency") },
  split: {
    name: "split", defaults: true,
    read: raw => {
      if (raw == null) return ok(null);
      const n = parseAmount(raw);
      return n >= 0 && n <= 1 ? ok(n) : bad(`split must be between 0 and 1, got '${raw}'`);
    },
  },
};
const ALL = Object.entries(FIELDS) as [keyof Row, Field<unknown>][];

// Problems between fields, checked on the text as written.
const RULES: [(r: Written) => boolean, string][] = [
  [r => r.split != null && (r.type ?? "").toLowerCase() === "income", "split does not apply to income"],
];

export const REQUIRED = ALL.filter(([, f]) => f.required).map(([, f]) => f.name);
export const DEFAULTABLE = ALL.filter(([, f]) => f.defaults).map(([, f]) => f.name);

export function toRow(record: Written): { row: Row } | { problems: string[] } {
  const reads = ALL.map(([key, f]) => [key, f.read(record[f.name])] as const);
  const problems = [
    ...reads.flatMap(([, r]) => ("problem" in r ? [r.problem] : [])),
    ...RULES.filter(([broken]) => broken(record)).map(([, problem]) => problem),
  ];
  if (problems.length) return { problems };
  return { row: Object.fromEntries(reads.map(([key, r]) => [key, (r as { value: unknown }).value])) as unknown as Row };
}

// A table's marker keys, as defaults by field name, and the keys that are not fields.
export function defaultsOf(pairs: [string, string][]): { defaults: Written; problems: string[] } {
  const known = pairs.filter(([key]) => DEFAULTABLE.includes(key.toLowerCase()));
  return {
    defaults: Object.fromEntries(known.map(([key, value]) => [key.toLowerCase(), value])),
    problems: pairs.filter(p => !known.includes(p)).map(([key]) => `unknown marker key '${key}' (expected ${list(DEFAULTABLE)})`),
  };
}

// A near-miss of a known column would be silently ignored: "Freq" would count yearly amounts as monthly.
export function headerProblems(header: string[]): string[] {
  const nearMiss = (col: string) => DEFAULTABLE.find(k => col !== k && col.startsWith(k.slice(0, 4)));
  return [
    ...REQUIRED.filter(col => !header.includes(col)).map(col => `missing column '${col}'`),
    ...header.flatMap(col => (nearMiss(col) ? [`unknown column '${col}', use '${nearMiss(col)}'`] : [])),
  ];
}

export const isBudgetShaped = (header: string[]) => REQUIRED.every(col => header.includes(col));

// Whether two texts for the field named `name` read as the same valid value: "Expense" and "expense", "0,50" and "0.5".
export function sameValue(name: string, a: string | undefined, b: string | undefined): boolean {
  const f = ALL.find(([, x]) => x.name === name)?.[1];
  const [x, y] = [f?.read(a), f?.read(b)];
  return !!x && !!y && "value" in x && "value" in y && x.value === y.value;
}

export const monthly = (r: Row) => (r.amount / MONTHS[r.frequency]) * (r.split ?? 1);
export const parentOf = (r: Row) => r.category.split(" > ")[0];
export const childOf = (r: Row) => r.category.split(" > ").slice(1).join(" > ");

// Names compared without case, accents or emoji variation selectors, and with " > " between parts.
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export const tidy = (s: string) => s.split(">").map(p => p.trim()).filter(Boolean).join(" > ");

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
