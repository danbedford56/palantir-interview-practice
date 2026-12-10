# Set 1, 2C: Coordinator status message (model answer)

Needs a small lookup on `DispatchManager`:
```ts
shipmentFor(requestId: string): Shipment | undefined {
  return [...this.shipments.values()].reverse().find((s) => s.requestIds.includes(requestId));
}
```
Then on `DepotOperations`:
```ts
describeForShelter(requestId: string): string {
  const r = this.requests.get(requestId);
  const shelter = this.ctx.shelters.get(r.shelterId);
  const gaps = r.lines
    .filter((l) => l.allocatedQty < l.requestedQty)
    .map((l) => `${this.ctx.catalog.get(l.skuCode).name}: ${l.allocatedQty} of ${l.requestedQty} (out of stock)`);
  const shipment = this.dispatch.shipmentFor(requestId);
  const eta = shipment ? shipment.departedAt + (ZONE_TRAVEL_MINUTES[shipment.zone] ?? DEFAULT_TRAVEL_MINUTES) : undefined;
  const headline: Record<RequestStatus, string> = {
    SUBMITTED: "received, waiting to be allocated",
    UNFULFILLABLE: "on hold: none of these items are in stock",
    PICKING: "being picked at the depot",
    STAGED: "packed, waiting for a truck",
    DISPATCHED: `on its way (ETA ${eta === undefined ? "unknown" : this.ctx.clock.format(eta)})`,
    DELIVERED: "delivered",
    DELIVERY_EXCEPTION: "delivered with problems; the depot will follow up",
    CANCELLED: "cancelled",
  };
  const parts = [`${shelter.name}: request ${r.id} is ${headline[r.status]}.`];
  if (gaps.length > 0) parts.push(`Short: ${gaps.join("; ")}.`);
  return parts.join(" ");
}
```
Sample output: `Westfield Library: request REQ-005 is delivered. Short: First aid kit: 25 of 30 (out of stock); Insulin cold pack: 5 of 10 (out of stock).`

**UX/design talking points**
- `Record<RequestStatus, string>` makes the compiler force you to write a message for **every** status, including new ones added later. Say this out loud; interviewers love it.
- Use **human names, not SKU codes**, and don't expose internal statuses like `DELIVERY_EXCEPTION` or pick task IDs.
- Lead with **what's missing**. For a shelter, "insulin: 5 of 10" is the most important sentence, and arguably MEDICAL shortfalls should come first or be highlighted.
- "Out of stock" is wrong for damaged short picks (REQ-001's rations). Fixing that properly means storing a shortage reason on the line, which is worth proposing.
- The ETA is a simple estimate from the travel table. Say so instead of presenting it as precise.
- The return type is a string now. A structured object would let a UI render it in different ways. Mention the trade-off.
