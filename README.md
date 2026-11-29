# Inventory for WebOS

Open **Office → Inventory** to track products, move stock between locations, count stock, and review purchase orders and reports.

Set a time zone and reporting currency for each location. Costs are recorded in the inventory currency. Local valuations use the conversion rates you enter and can be exported from **Locations**. Use **History → Correct transfer** to return available stock from a recorded transfer and retain both movements in the journal.

Save an editable `.stockroom` project in **My files**. Reopen it from Files to continue with the same balances, movement history, and product photos. Anon files are temporary within the guest session.

With Node 24.22.3, run `npm ci`, `npm test -- --maxWorkers=2`, and `npm run build`. The editor and its inventory journal run in JavaScript. [Integration and physical phone replay](WEBOS.md)

[Original HeyPuter source revision](https://github.com/HeyPuter/everything/tree/4942b165249ac1bec4109063cee242824877309e/src/inventory) · [MIT license](LICENSE) · [Third-party notices](public/legal)
