# Inventory for WebOS

Open **Management → Assets & Inventory → Inventory** to track products, move stock between locations, count stock, and review purchase orders and reports.

Set a time zone and reporting currency for each location. Costs are recorded in the inventory currency. Local valuations use the conversion rates you enter and can be exported from **Locations**. Use **History → Correct transfer** to return available stock from a recorded transfer and retain both movements in the journal.

When signed in, use **Save** and **Open** in Inventory to keep your stockroom under your WebOS account. Inventory restores your balances, movement history, and product photos. **Download** saves an editable `.stockroom` copy to your device. **My files** can open a separate stockroom file. Anon files are temporary within the guest session.

With Node 24.22.3, run `npm ci`, `npm test -- --maxWorkers=2`, and `npm run build`. The editor and its inventory journal run in JavaScript. [Integration and physical phone replay](WEBOS.md)

[Original HeyPuter source revision](https://github.com/HeyPuter/everything/tree/4942b165249ac1bec4109063cee242824877309e/src/inventory) · [MIT license](LICENSE) · [Third-party notices](public/legal)
