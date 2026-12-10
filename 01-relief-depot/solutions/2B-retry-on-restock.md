# Set 1, 2B: Retry when stock arrives (model answer)

```ts
// DepotOperations
receiveStock(skuCode: string, location: string, qty: number): void {
  this.inventory.receive(skuCode, location, qty);
  for (const request of this.requests.withStatus("UNFULFILLABLE")) {
    if (!request.lines.some((l) => l.skuCode === skuCode && l.allocatedQty < l.requestedQty)) continue;
    this.requests.update(request.id, { status: "SUBMITTED" });
    this.requests.addNote(request.id, `Retrying allocation: ${qty} x ${skuCode} received`);
  }
  this.allocator.run();
}
```
Verify: `ops.receiveStock("INSULIN", "COLD-1", 15)` moves REQ-006 to `PICKING`.

**UX/design talking points**
- Order is already handled, because `Allocator.run()` sorts by urgency. Re-using that means a retried LOW request can't jump a fresh CRITICAL one.
- **Partially filled requests that already shipped** can't go back to SUBMITTED. The clean answer is to auto-create a *backorder* request for the remainder (a nice extension).
- The note gives coordinators a visible trail ("moving again because X arrived").
- Should a request stay UNFULFILLABLE forever? Maybe it should expire after N hours, or ask the shelter whether they still need it, since needs change fast in a disaster.
