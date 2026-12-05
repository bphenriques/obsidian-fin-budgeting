import {
  App, Editor, type EditorPosition, EditorSuggest, type EditorSuggestContext, type EditorSuggestTriggerInfo,
  MarkdownRenderChild, Plugin, PluginSettingTab, Setting, TAbstractFile, debounce, parseYaml,
} from "obsidian";
import { type Entry, type Group, type Summary, byCategory, bySection, cellSpans, fold, parse, summarize, variants } from "./core.ts";

interface Settings {
  currency: string;
}

const DEFAULT_SETTINGS: Settings = { currency: "" };

const VIEWS = ["overview", "expenses", "savings", "sections"] as const;
const PERIODS = ["month", "year", "both"] as const;
type View = (typeof VIEWS)[number];
type Period = (typeof PERIODS)[number];

interface Options {
  view?: View;
  period: Period;
  folder: string;
}

export default class FinBudgeting extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;

  async onload() {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
    this.addSettingTab(new FinSettingTab(this.app, this));
    this.registerMarkdownCodeBlockProcessor("fin", (source, el, ctx) => {
      ctx.addChild(new FinBlock(el, this, source, ctx.sourcePath));
    });
    const suggest = new CategorySuggest(this.app);
    this.registerEditorSuggest(suggest);
    this.registerEvent(this.app.vault.on("modify", () => suggest.forget()));
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

function parseOptions(source: string, notePath: string): Options {
  const raw: unknown = parseYaml(source) ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("block body must be YAML keys: view, period, folder");
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (!["view", "period", "folder"].includes(key)) throw new Error(`unknown option '${key}'`);
  }
  if (o.view != null && !VIEWS.includes(o.view as View)) throw new Error(`view must be one of ${VIEWS.join(", ")}`);
  if (o.period != null && !PERIODS.includes(o.period as Period)) throw new Error(`period must be one of ${PERIODS.join(", ")}`);
  const noteFolder = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
  return {
    view: o.view as View | undefined,
    period: (o.period as Period | undefined) ?? "month",
    folder: String(o.folder ?? noteFolder).replace(/\/+$/, ""),
  };
}

class FinBlock extends MarkdownRenderChild {
  private generation = 0;
  // Which details sections are expanded, so a refresh keeps them; expenses start open.
  private open = new Set<string>(["expense"]);
  private plugin: FinBudgeting;
  private source: string;
  private notePath: string;
  private prefix = "";

  constructor(el: HTMLElement, plugin: FinBudgeting, source: string, notePath: string) {
    super(el);
    this.plugin = plugin;
    this.source = source;
    this.notePath = notePath;
  }

  onload() {
    const refresh = debounce(() => void this.render(), 300, true);
    const inFolder = (path: string) => path.endsWith(".md") && path.startsWith(this.prefix);
    const vault = this.plugin.app.vault;
    const onChange = (f: TAbstractFile) => { if (inFolder(f.path)) refresh(); };
    this.registerEvent(vault.on("modify", onChange));
    this.registerEvent(vault.on("create", onChange));
    this.registerEvent(vault.on("delete", onChange));
    this.registerEvent(vault.on("rename", (f, oldPath) => { if (inFolder(f.path) || inFolder(oldPath)) refresh(); }));
    void this.render();
  }

  private async render() {
    const generation = ++this.generation;
    const root = createDiv({ cls: "fin" });
    try {
      const options = parseOptions(this.source, this.notePath);
      this.prefix = options.folder ? options.folder + "/" : "";
      const vault = this.plugin.app.vault;
      const files = vault.getMarkdownFiles().filter(f => f.path.startsWith(this.prefix));
      const texts = await Promise.all(files.map(f => vault.cachedRead(f)));
      if (generation !== this.generation) return;

      const parsed = files.map((f, i) => ({ file: f, budget: parse(texts[i], f.path) })).filter(p => p.budget.tables.length > 0 || p.budget.errors.length > 0);
      const errors = parsed.flatMap(p => p.budget.errors);
      if (parsed.length === 0) {
        notice(root, "1 problem", [`No <!-- fin:budget --> tables in '${options.folder || "/"}'.`]);
      } else {
        // Problems are listed above the totals rather than hiding them: rows with errors are left out.
        if (errors.length) notice(root, `${errors.length} problem${errors.length === 1 ? "" : "s"}, totals leave these rows out`, errors);
        const entries = parsed.flatMap(p => p.budget.entries);
        const spellings = variants(entries);
        if (spellings.length) notice(root, "categories spelled more than one way", spellings.map(g => g.join(" / ")), "fin-warnings");
        const updated = Math.max(...parsed.map(p => p.file.stat.mtime));
        const r = new Renderer(root, this.plugin.settings.currency, this.open);
        const views: View[] = options.view ? [options.view] : [...VIEWS];
        for (const view of views) {
          if (view === "overview") r.overview(entries, options.period, updated);
          if (view === "expenses") r.groups(entries, options.period, "expense");
          if (view === "savings") r.groups(entries, options.period, "savings");
          if (view === "sections") r.sections(entries, options.period);
        }
      }
    } catch (e) {
      notice(root, "1 problem", [e instanceof Error ? e.message : String(e)]);
    }
    if (generation === this.generation) this.containerEl.replaceChildren(root);
  }
}

function notice(root: HTMLElement, title: string, messages: string[], cls = "fin-errors") {
  const box = root.createDiv({ cls });
  box.createEl("strong", { text: `fin: ${title}` });
  const ul = box.createEl("ul");
  for (const m of messages) ul.createEl("li", { text: m });
}

// classList rejects empty tokens, so conditional classes are filtered first.
const classes = (...cls: (string | false | undefined)[]) => cls.filter((c): c is string => !!c);

interface LineOptions {
  of?: number;
  tone?: "income" | "expense" | "savings" | "shared" | "positive" | "negative";
  bold?: boolean;
  dim?: boolean;
  indent?: boolean;
  lead?: boolean;
}

class Renderer {
  private root: HTMLElement;
  private money: Intl.NumberFormat;
  private percent = new Intl.NumberFormat(undefined, { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
  private open: Set<string>;

  constructor(root: HTMLElement, currency: string, open: Set<string>) {
    this.root = root;
    this.open = open;
    // Whole units: these are estimates, and cents only cost width on a phone.
    const whole = { minimumFractionDigits: 0, maximumFractionDigits: 0 };
    this.money = new Intl.NumberFormat(undefined, currency ? { style: "currency", currency, ...whole } : whole);
  }

  // Drops the space between amount and symbol (12,34 € -> 12,34€) to save width on phones.
  private fmt(n: number): string {
    const parts = this.money.formatToParts(n);
    return parts.filter((p, i) => !(p.type === "literal" && /^\s+$/.test(p.value)
      && (parts[i - 1]?.type === "currency" || parts[i + 1]?.type === "currency"))).map(p => p.value).join("");
  }

  private line(parent: HTMLElement, label: string, values: number[], o: LineOptions = {}) {
    const row = parent.createDiv({ cls: classes("fin-line", o.bold && "is-bold", o.dim && "is-dim", o.indent && "is-indent", o.lead && "is-lead") });
    row.createDiv({ cls: "fin-label", text: label });
    for (const v of values) row.createDiv({ cls: classes("fin-value", o.tone && `fin-${o.tone}`), text: this.fmt(v) });
    row.createDiv({ cls: "fin-pct", text: o.of ? this.percent.format(values[0] / o.of) : "" });
  }

  private bar(parent: HTMLElement, value: number, total: number, tone: "expense" | "savings") {
    const fill = parent.createDiv({ cls: "fin-bar" }).createDiv({ cls: `fin-bar-fill fin-${tone}` });
    fill.setCssProps({ "--fin-fill": `${total > 0 ? Math.min(100, Math.max(0, (value / total) * 100)) : 0}%` });
  }

  overview(entries: Entry[], period: Period, updated: number) {
    const months = period === "both" ? [1, 12] : [period === "year" ? 12 : 1];
    const cols = months.map(m => summarize(entries, m));
    const v = (key: keyof Summary) => cols.map(c => c[key] as number);
    const { income, unallocated } = cols[0];
    const hasShared = entries.some(e => e.shared);

    const section = this.root.createDiv({ cls: "fin-section" });
    const header = section.createDiv({ cls: "fin-header" });
    header.createSpan({ cls: "fin-title", text: period === "both" ? "Overview" : `${period === "year" ? "Yearly" : "Monthly"} overview` });
    header.createSpan({ cls: "fin-stamp", text: `Updated ${stamp(updated)}` });
    if (period === "both") {
      const head = section.createDiv({ cls: "fin-line fin-columns" });
      head.createDiv({ cls: "fin-label" });
      head.createDiv({ cls: "fin-value", text: "Monthly" });
      head.createDiv({ cls: "fin-value", text: "Yearly" });
      head.createDiv({ cls: "fin-pct" });
    }

    // The answer first: what is left once expenses and savings are covered.
    this.line(section, "Unallocated", v("unallocated"), { tone: unallocated >= 0 ? "positive" : "negative", bold: true, lead: true });
    section.createEl("hr", { cls: "fin-separator" });
    this.line(section, "Income", v("income"), { tone: "income", bold: true });
    this.line(section, "Expenses", v("expense"), { of: income, tone: "expense", bold: true });
    if (hasShared) {
      this.line(section, "Personal expenses", v("personal"), { of: income, indent: true, dim: true });
      this.line(section, "Shared expenses", v("shared"), { of: income, indent: true, tone: "shared" });
    }
    this.line(section, "Savings", v("savings"), { of: income, tone: "savings", bold: true });
    section.createEl("hr", { cls: "fin-separator" });
    // Shared expenses plus shared savings: what goes to the joint account.
    if (hasShared) this.line(section, "To the joint account", v("sharedTransfer"), { tone: "shared" });
    if (cols[0].setAside) this.line(section, "Set aside for non-monthly bills", v("setAside"), { dim: true });
  }

  private details(kind: string, title: string): HTMLElement {
    const details = this.root.createEl("details", { cls: "fin-details" });
    details.open = this.open.has(kind);
    details.addEventListener("toggle", () => { if (details.open) this.open.add(kind); else this.open.delete(kind); });
    details.createEl("summary", { cls: `fin-${kind}`, text: title });
    return details.createDiv({ cls: "fin-details-content" });
  }

  groups(entries: Entry[], period: Period, kind: "expense" | "savings") {
    const months = period === "year" ? 12 : 1;
    const s = summarize(entries, months);
    const [total, share] = kind === "expense" ? [s.income, "income"] : [s.savings, "savings"];
    const per = months === 12 ? "Yearly" : "Monthly";
    const content = this.details(kind, `${per} ${kind === "expense" ? "expenses" : "savings"} by category (% of ${share})`);
    for (const g of byCategory(entries, months)[kind]) this.group(content, g, total, kind);
  }

  sections(entries: Entry[], period: Period) {
    const months = period === "year" ? 12 : 1;
    const found = bySection(entries, months);
    const content = this.details("sections", `${months === 12 ? "Yearly" : "Monthly"} by section`);
    for (const s of found) {
      const repeated = found.filter(o => o.name === s.name).length > 1;
      const note = s.source.replace(/^.*\//, "").replace(/\.md$/, "");
      this.line(content, repeated ? `${s.name} (${note})` : s.name, [s.amount]);
    }
  }

  private group(parent: HTMLElement, g: Group, total: number, kind: "expense" | "savings") {
    const wrap = parent.createDiv({ cls: "fin-group" });
    this.line(wrap, g.name, [g.amount], { of: total, tone: kind, bold: true });
    this.bar(wrap, g.amount, total, kind);
    if (g.items.length > 1 || g.items[0].name !== "") {
      for (const it of g.items) this.line(wrap, it.name || "—", [it.amount], { of: total, indent: true, dim: true });
    }
  }
}

// Absolute, so it never goes stale between re-renders: a time today, a date otherwise.
function stamp(ts: number): string {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// Offers the categories already in use while the cursor is in the Category cell of a budget table: the dropdown a
// spreadsheet would give, so a new row does not start a second spelling of an existing category.
class CategorySuggest extends EditorSuggest<string> {
  private names: string[] | null = null;

  forget() {
    this.names = null;
  }

  onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
    const line = editor.getLine(cursor.line);
    if (!line.trimStart().startsWith("|")) return null;
    let top = cursor.line;
    while (top > 0 && editor.getLine(top - 1).trimStart().startsWith("|")) top--;
    if (cursor.line < top + 2) return null;   // the header and delimiter rows
    let above = top - 1;
    while (above >= 0 && editor.getLine(above).trim() === "") above--;
    if (above < 0 || !/^\s*<!--\s*fin:budget/i.test(editor.getLine(above))) return null;
    const column = cellSpans(editor.getLine(top)).findIndex(c => c.text.toLowerCase() === "category");
    const cell = cellSpans(line)[column];
    if (column < 0 || !cell || cursor.ch < cell.start || cursor.ch > cell.end) return null;
    const typed = line.slice(cell.start, cursor.ch).trimStart();
    const end = Math.max(cursor.ch, cell.start + line.slice(cell.start, cell.end).trimEnd().length);
    return { start: { line: cursor.line, ch: cursor.ch - typed.length }, end: { line: cursor.line, ch: end }, query: typed };
  }

  async getSuggestions(context: EditorSuggestContext): Promise<string[]> {
    this.names ??= await this.load();
    const query = fold(context.query);
    const hits = this.names.filter(n => fold(n).includes(query));
    return hits.sort((a, b) => Number(!fold(a).startsWith(query)) - Number(!fold(b).startsWith(query))).slice(0, 20);
  }

  private async load(): Promise<string[]> {
    const { vault } = this.app;
    const texts = await Promise.all(vault.getMarkdownFiles().map(async f => ({ f, text: await vault.cachedRead(f) })));
    const entries = texts.filter(t => t.text.includes("fin:budget")).flatMap(t => parse(t.text, t.f.path).entries);
    return [...new Set(entries.map(e => (e.sub ? `${e.category} > ${e.sub}` : e.category)))].sort((a, b) => a.localeCompare(b));
  }

  renderSuggestion(name: string, el: HTMLElement) {
    el.setText(name);
  }

  selectSuggestion(name: string) {
    if (this.context) this.context.editor.replaceRange(name, this.context.start, this.context.end);
  }
}

class FinSettingTab extends PluginSettingTab {
  private plugin: FinBudgeting;

  constructor(app: App, plugin: FinBudgeting) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName("Currency")
      .setDesc("ISO 4217 code such as EUR or USD. Leave empty for plain numbers.")
      .addText(t => t.setPlaceholder("EUR").setValue(this.plugin.settings.currency).onChange(async value => {
        const code = value.trim().toUpperCase();
        try {
          if (code) new Intl.NumberFormat(undefined, { style: "currency", currency: code });
          this.plugin.settings.currency = code;
          await this.plugin.saveSettings();
        } catch {
          // Ignore partial input until it forms a valid code.
        }
      }));
  }
}
