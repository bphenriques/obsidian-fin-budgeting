# Fin Budgeting

An Obsidian plugin for planning a recurring budget in plain markdown tables. It estimates where the money
goes each month and year. It does not track transactions.

Notes hold only data; a `fin` code block renders the totals and refreshes as you edit.

![The overview and expenses by category, with made-up figures](docs/screenshot.png)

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

This renders the overview (unallocated first, then income, expenses, savings, the transfer to the joint account
and what non-monthly bills come to per month), expenses and savings by category, totals by section, and a list of
problems or categories spelled more than one way. Typing in a Category cell offers the categories already in use.

## Format

| Key or column | Values |
| --- | --- |
| `type` | `income`, `expense` or `savings` |
| `frequency` | `monthly`, `quarterly` or `yearly`; amortised into the monthly view |
| `split` | your share, `0` to `1`, of a shared cost; the row holds the full amount and counts your share, which sums into **To the joint account** |
| Category | `Parent > Child` groups under the parent |
| Amount | `1234.56`, `1.234,56`, `1 234` or with a currency symbol. `1.234` is ambiguous and rejected |

Category and amount are required. Other columns are free-form. An empty cell takes the marker's default,
so a row cannot opt out of a table's `split`: keep shared and personal rows in separate tables.

## Block options

```fin
view: overview      # overview, expenses, savings or sections; omit for all
period: both        # month (default), year or both
folder: finance     # defaults to the note's folder
```

The currency (ISO code, such as `EUR`) is set in the plugin settings. Numbers follow the system locale.

## Install

Not in the community store. Install with [BRAT](https://github.com/TfTHacker/obsidian42-brat): add
`bphenriques/obsidian-fin-budgeting`.

## CLI

`fin` reads the same notes from a terminal or an agent's tools: `nix run github:bphenriques/obsidian-fin-budgeting -- summary --dir finance`.

Run `fin` for its commands. `entries` prints each row's `path:line` id, and the write commands (`set`, `add`,
`remove`, `rename-category`) take that id and the row's category as a guard, keep tables aligned, refuse a change
that would add a problem, and print totals before and after. `--dry-run` checks a change without saving it, and
`--json` prints results as JSON for programs.

## Development

```sh
nix develop     # or any Node 24
npm ci
npm run check && npm test && npm run build
```

Release by bumping `manifest.json` and `versions.json`, then pushing a tag with the same version.
