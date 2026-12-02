# Fin Budgeting

An Obsidian plugin for planning a recurring budget in plain markdown tables. It estimates where the money
goes each month and year. It does not track transactions.

Notes hold only data; a `fin` code block renders the totals and refreshes as you edit.

## Example

Put a marker above a table. Marker keys are defaults for rows that leave that column empty.

```markdown
<!-- fin:budget type=expense frequency=monthly -->

| Category      | Description | Amount | Frequency | Split |
| ------------- | ----------- | -----: | --------- | ----- |
| Home > Rent   | Rent        |   1200 |           | 0.5   |
| Home > Tax    | Property    |    600 | yearly    | 0.5   |
| Car > Fuel    | Fuel        |     60 |           |       |
```

Then, anywhere in the same folder:

````markdown
```fin
```
````

This renders an overview (income, expenses, savings, unallocated), expenses and savings by category, and
the source notes.

## Format

| Key or column | Values |
| --- | --- |
| `type` | `income`, `expense` or `savings` |
| `frequency` | `monthly`, `quarterly` or `yearly`; amortised into the monthly view |
| `split` | your share, `0` to `1`, of a shared cost; sums into **Shared transfer** |
| Category | `Parent > Child` groups under the parent |
| Amount | `1234.56`, `1.234,56`, `1 234` or with a currency symbol. `1.234` is ambiguous and rejected |

Category and amount are required. Other columns are free-form.

## Block options

```fin
view: overview      # overview, expenses, savings or sources; omit for all
period: both        # month (default), year or both
folder: finance     # defaults to the note's folder
```

The currency (ISO code, such as `EUR`) is set in the plugin settings. Numbers follow the system locale.

## Install

Not in the community store. Install with [BRAT](https://github.com/TfTHacker/obsidian42-brat): add
`bphenriques/obsidian-fin-budgeting`.

## Development

```sh
nix develop     # or any Node 24
npm ci
npm run check && npm test && npm run build
```

Release by bumping `manifest.json` and `versions.json`, then pushing a tag with the same version.
