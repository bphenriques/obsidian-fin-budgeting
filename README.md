# Fin Budgeting

An Obsidian plugin for planning a recurring budget in plain markdown tables. It estimates where the money
goes each month and year. It does not track transactions.

Notes hold only data; a `fin` code block renders the totals and refreshes as you edit.

![Overview and expenses by category, with made-up figures](docs/screenshot.png)

## Example

Put a marker above a table. Marker keys are defaults for rows that leave that column empty.

```markdown
<!-- fin:budget type=expense frequency=monthly -->

| Category    | Amount | Frequency | Split |
| ----------- | -----: | --------- | ----- |
| Home > Rent |   1200 |           | 0.5   |
| Home > Tax  |    600 | yearly    | 0.5   |
| Car > Fuel  |     60 |           |       |
```

Then, anywhere in the same folder:

````markdown
```fin
```
````

This renders an overview (income, expenses, savings, unallocated), expenses and savings by category, and
a problems list if any row is invalid.

## Format

| Key or column | Values |
| --- | --- |
| `type` | `income`, `expense` or `savings` |
| `frequency` | `monthly`, `quarterly` or `yearly`; amortised into the monthly view |
| `split` | your share, `0` to `1`, of a shared cost; sums into **Shared transfer** |
| Category | `Parent > Child` groups under the parent |
| Amount | `1234.56`, `1.234,56`, `1 234` or with a currency symbol. `1.234` is ambiguous and rejected |

Category and amount are required. Other columns are free-form. An empty cell takes the marker's default,
so a row cannot opt out of a table's `split`: keep shared and personal rows in separate tables.

## Block options

```fin
view: overview      # overview, expenses or savings; omit for all
period: both        # month (default), year or both
folder: finance     # defaults to the note's folder
```

The currency (ISO code, such as `EUR`) is set in the plugin settings. Numbers follow the system locale.

## Install

Not in the community store. Install with [BRAT](https://github.com/TfTHacker/obsidian42-brat): add
`bphenriques/obsidian-fin-budgeting`.

## CLI

`fin` reads the same notes from a terminal or an agent's tools: `nix run github:bphenriques/obsidian-fin-budgeting -- summary --dir finance`.

```text
fin summary [--period month|year|both] [--adjust <entry>=<amount>]...
fin entries [query]
fin categories [--period month|year]
fin sections
fin set <entry> --category <category> [--amount <amount> | --by <difference>] [--to-category <category>] [--to-description <text>] [--was <amount>] [--dry-run]
fin add [<note>] --under <heading> --category <category> --amount <amount> [--description ...] [--type ...] [--frequency ...] [--split ...] [--dry-run]
fin remove <entry> --category <category> [--was <amount>] [--dry-run]
fin rename-category --from <category> --to <name> [--count <rows>] [--dry-run]
```

`entries` prints each row's `path:line` id. The write commands take that id plus the row's category as a
guard (and `--was` its amount), keep the table aligned, refuse a change that would add a problem or break out
of its cell, and print totals before and after. Amounts are absolute (`--amount=-20` is a refund); `--by` adds a
difference, and `--to-category`/`--to-description` rename a row in place. `--dry-run` checks a change without
saving it, `--adjust` answers what-if questions, and `--json` prints results as JSON for programs.
`categories` totals each category; `rename-category` renames one and everything under it across notes, merging
into an existing name if there is one.

## Development

```sh
nix develop     # or any Node 24
npm ci
npm run check && npm test && npm run build
```

Release by bumping `manifest.json` and `versions.json`, then pushing a tag with the same version.
