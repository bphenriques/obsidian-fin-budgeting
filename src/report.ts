// What the budget adds up to. Works on entries alone, whatever note format they came from.
// `months` scales the monthly view: 1 for a month, 12 for a year.

import { type Entry, type Kind, childOf, fold, monthly, parentOf } from "./budget.ts";

export interface Summary {
  income: number;
  expense: number;
  savings: number;
  personal: number;
  shared: number;
  sharedTransfer: number;
  unallocated: number;
  setAside: number;   // what non-monthly bills come to: the amount to put aside for them
}

export interface Group {
  name: string;
  amount: number;
  rows: number;
  items: { name: string; amount: number }[];
}

export interface SectionTotal {
  section: string;
  note: string;
  amount: number;
  rows: number;
}

export function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    out.set(k, [...(out.get(k) ?? []), x]);
  }
  return out;
}

const total = (es: Entry[], months: number) => es.reduce((s, e) => s + monthly(e), 0) * months;
const largestFirst = (a: { amount: number }, b: { amount: number }) => b.amount - a.amount;
const shared = (e: Entry) => e.split != null;
const of = (entries: Entry[], kind: Kind) => entries.filter(e => e.kind === kind);

export function summarize(entries: Entry[], months = 1): Summary {
  const sum = (es: Entry[]) => total(es, months);
  const expense = of(entries, "expense");
  const savings = of(entries, "savings");
  const incomeTotal = sum(of(entries, "income"));
  const expenseTotal = sum(expense);
  const savingsTotal = sum(savings);
  const sharedTotal = sum(expense.filter(shared));
  return {
    income: incomeTotal,
    expense: expenseTotal,
    savings: savingsTotal,
    personal: expenseTotal - sharedTotal,
    shared: sharedTotal,
    sharedTransfer: sum([...expense, ...savings].filter(shared)),
    unallocated: incomeTotal - expenseTotal - savingsTotal,
    setAside: sum(expense.filter(e => e.frequency !== "monthly")),
  };
}

// Each kind's categories, largest first, with their sub-categories and row counts.
export function byCategory(entries: Entry[], months = 1): { [k in Kind]: Group[] } {
  const groups = (es: Entry[]): Group[] => [...groupBy(es, parentOf)].map(([name, xs]) => ({
    name,
    amount: total(xs, months),
    rows: xs.length,
    items: [...groupBy(xs, childOf)].map(([child, ys]) => ({ name: child, amount: total(ys, months) })).sort(largestFirst),
  })).sort(largestFirst);
  return { income: groups(of(entries, "income")), expense: groups(of(entries, "expense")), savings: groups(of(entries, "savings")) };
}

// In the order the notes list them.
export function bySection(entries: Entry[], months = 1): SectionTotal[] {
  return [...groupBy(entries, e => `${e.note}\n${e.section}`).values()].map(es => ({
    section: es[0].section, note: es[0].note, amount: total(es, months), rows: es.length,
  }));
}

// Category names that differ only by case or accents, which would otherwise split one category in two.
export const variants = (entries: Entry[]): string[][] =>
  [...groupBy([...new Set(entries.map(e => e.category))], fold).values()].filter(g => g.length > 1);
