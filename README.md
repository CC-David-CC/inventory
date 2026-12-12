# Inventory for WebOS

Open **Management → Assets & Inventory → Inventory** to track products, move stock between locations, count stock, and review purchase orders and reports.

Set a time zone and reporting currency for each location. Costs are recorded in the inventory currency. Local valuations use the conversion rates you enter and can be exported from **Locations**. Use **History → Correct transfer** to return available stock from a recorded transfer and retain both movements in the journal.

When signed in, use **Save** and **Open** in Inventory to keep your stockroom under your WebOS account. Inventory restores your balances, movement history, and product photos. **Download** saves an editable `.stockroom` copy to your device. **My files** can open a separate stockroom file. Anon files are temporary within the guest session.

With Node 24.22.3, run `npm ci`, `npm test -- --maxWorkers=2`, and `npm run build`. The editor and its inventory journal run in JavaScript. [Integration and physical phone replay](WEBOS.md)

[Original HeyPuter source revision](https://github.com/HeyPuter/everything/tree/4942b165249ac1bec4109063cee242824877309e/src/inventory) · [MIT license](LICENSE) · [Third-party notices](public/legal)

## Branch transfers

A manager opens a saved stockroom, chooses **Branch transfers** and selects **Plan a branch transfer**. Choose two separately named branches, two different storekeepers and a Fleet operator. Choose each product once. Counted goods use whole units and measured goods allow up to three decimal places. **Review transfer plan** shows quantities, route and assignments before saving. Planning leaves stock in place.

The sending storekeeper reviews and confirms dispatch. Until dispatch, the manager can review and confirm cancellation. The carrier links departure and delivery from the same signed Fleet project. The receiving storekeeper checks the shipment and confirms receipt. **Assignments and signed revisions** shows the underlying editions.

Use **Find a transfer** or the read-only window command `find-transfers`. Pass a single `query` string of 1–120 characters. All search words must match the branch names, reference, owner or status. Both use the current account’s visible transfer list. The command returns `total` and up to 20 `transfers` with `reference`, `origin`, `destination`, `owner` and `status`. The server lists up to 100 recent visible transfers. Empty queries, extra arguments and stale window or account access are rejected. Changes require the assigned worker’s interactive review.

### Isolated browser rehearsal

On December 12, 2026, Chromium passed the branch workflow at 390 × 724 with touch emulation and 1280 × 840 with both Intel UHD Graphics 620 and SwiftShader. Software rendering supported these tasks. The rehearsal uses the Inventory command dispatcher, request validation and browser module with synthetic project, role, Fleet and database state. Live sign-in, PostgreSQL authorization, multi-user concurrency and real Fleet signatures require separate verification.

Run from a WebOS checkout with Playwright, Chromium and the backend Python dependencies available. Set `VIEWER` to a local unpacked viewer root containing `assets/desktop/apps.json`. Use `--service-python` for a separate backend interpreter if needed. Add `--source` to test the local branch module and stylesheet over the package.

```sh
export PYTHONPATH="$PWD/platform/accounts/src:$PWD/platform/storage/src:$PWD/platform/runtime/src"
registry="$PWD/platform/runtime/active-system/assets/desktop/command-registry.mjs"
evidence="$(mktemp -d)"
python3 apps/inventory/tests/branch_workflows.py "$VIEWER" "$registry" "$evidence" --renderer soft
python3 apps/inventory/tests/branch_workflows.py "$VIEWER" "$registry" "$evidence" --renderer gpu --adapter Intel
```
