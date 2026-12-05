# Example budget

Made-up figures used by the tests. Update the expected totals in `src/report.test.ts` when editing.

## Income
<!-- fin:budget type=income -->

| Category | Description | Amount | Frequency |
| -------- | ----------- | -----: | --------- |
| Salary   | Salary      |   1000 | monthly   |
| Bonus    | Bonus       |    600 | yearly    |

## Shared expenses
<!-- fin:budget type=expense frequency=monthly split=0.5 -->

| Category       | Description | Amount | Frequency |
| -------------- | ----------- | -----: | --------- |
| Home > Rent    | Rent        |    500 |           |
| Home > Utility | Utility     |     45 | quarterly |

## Personal expenses
<!-- fin:budget type=expense frequency=monthly -->

| Category  | Description | Amount |
| --------- | ----------- | -----: |
| Groceries | Groceries   |    200 |

## Yearly
<!-- fin:budget type=expense frequency=yearly -->

| Category  | Description | Amount |
| --------- | ----------- | -----: |
| Insurance | Insurance   |     90 |

## Savings, with a per-row Type column
<!-- fin:budget frequency=monthly -->

| Category          | Description   | Amount | Type    | Frequency | Split |
| ----------------- | ------------- | -----: | ------- | --------- | ----- |
| Invest            | Index fund    |    100 | savings |           |       |
| Emergency         | Emergency     |    600 | savings | yearly    |       |
| Emergency > Joint | Joint reserve |     40 | savings |           | 0.5   |
