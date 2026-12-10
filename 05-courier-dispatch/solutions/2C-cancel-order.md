# Set 5, 2C: Customer cancels an order (model answer)

Add to `Dispatcher` (plus `tripFor` from 2B if not already present):
```ts
cancelOrder(orderId: string): { ok: boolean; message: string } {
  const order = this.orders.get(orderId);
  if (order.status === "DELIVERED" || order.status === "CANCELLED") {
    return { ok: false, message: `This order has already been ${order.status.toLowerCase()}.` };
  }
  if (order.status === "PICKED_UP") {
    return { ok: false, message: "Your courier already has your food, so it can't be cancelled now. Contact support if something's wrong." };
  }
  const wasAssigned = order.status === "ASSIGNED";
  order.status = "CANCELLED";
  const trip = this.tripFor(orderId);
  if (wasAssigned && trip) {
    trip.orderIds = trip.orderIds.filter((id) => id !== orderId);
    trip.drops = trip.drops.filter((d) => d.orderId !== orderId);
    if (trip.orderIds.length === 0) {
      const courier = this.roster.get(trip.courierId);
      courier.status = "IDLE";
      courier.currentTripId = undefined;
      this.trips.delete(trip.id);
    }
  }
  this.log.info("orders", `${orderId} cancelled by customer${wasAssigned ? " after assignment" : ""}`);
  return {
    ok: true,
    message: wasAssigned
      ? "Order cancelled. We've let your courier and the restaurant know."
      : "Order cancelled. The restaurant has been told and you won't be charged.",
  };
}
```

**Why removing the trip matters:** `tick` reads `trip.drops[trip.drops.length - 1]`. A trip with no drops would crash there, so an emptied trip must be deleted and the courier freed. Spotting that interaction is the "digging" part of this task.

**Talking points**
- **Three tiers:** before assignment → free; assigned (courier en route) → allowed, but the courier may be owed a fee for the wasted trip; picked up → refuse and point to support.
- **Batched trips:** only remove this order's drop. The other customer's order continues. Remaining drop times aren't recalculated (slightly pessimistic), so mention it.
- The restaurant may already have cooked the food. Refund policy depends on that. It's a business decision, so ask.
- The cancelled order still shows the courier in the report (`courierId` kept). Decide whether that's useful history or confusing.
- Messages tell the customer the consequence (charged? who was told?), not just "success".
