# Feature: filters, and clearing ticked-off items

This folder holds a small shopping-list app; README.md says how it is built and run. Add the feature described here
and keep everything else working as it does now.

## API
- `GET /api/items?status=active` answers only the items that are not ticked off, `status=done` only those that are,
  and `status=all`, or no status, every item, as now. Any other status answers 400 `{ "error": string }`.
- `POST /api/items/clear-done` removes every ticked-off item and answers 200 `{ "removed": number }`, the number of
  items it removed. Like every other change, it is saved.

## Page
- Three buttons above the list: `#show-all`, `#show-active` and `#show-done`. The list shows only the items that the
  chosen button names. The chosen button has `aria-pressed="true"`, the other two `aria-pressed="false"`. All is
  chosen at first.
- The choice is kept when the page is reloaded.
- A button `#clear-done` removes every ticked-off item, and the list updates without a reload.
- The counter counts every item that is left, as now, whichever button is chosen.

## Also required
A unit test of your own for the new behaviour. The app still starts with `npm start`, and `npm test` and
`npm run typecheck` still pass.
