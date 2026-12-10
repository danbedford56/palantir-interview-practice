# Set 5, 2A: Courier declines an offer (model answer)

In `Dispatcher`, add a field and filter on it in `bestCourier`:
```ts
private readonly declinedBy = new Map<string, Set<string>>(); // order id -> courier ids
...
const eligible = this.roster
  .idle()
  .filter((c) => zonesNeeded.every((z) => c.profile.zones.includes(z)))
  .filter((c) => !this.declinedBy.get(order.id)?.has(c.id));
```

Then add:
```ts
decline(tripId: string, reason: string): { ok: boolean; message: string } {
  const trip = this.trips.get(tripId);
  if (!trip) return { ok: false, message: `Unknown trip ${tripId}` };
  const courier = this.roster.get(trip.courierId);
  if (courier.currentTripId !== trip.id) return { ok: false, message: `${tripId} is no longer active` };
  if (this.clock.now() >= trip.pickupAt) {
    return { ok: false, message: "You've already collected this order. Contact support to hand it over." };
  }
  for (const id of trip.orderIds) {
    const order = this.orders.get(id);
    order.status = "READY";
    order.courierId = undefined;
    this.declinedBy.set(id, new Set([...(this.declinedBy.get(id) ?? []), courier.id]));
  }
  courier.status = "IDLE";
  courier.currentTripId = undefined;
  this.trips.delete(trip.id);
  this.log.warn("dispatch", `${courier.name} declined ${trip.id} (${reason}); re-offering ${trip.orderIds.join(", ")}`);
  return { ok: true, message: "No problem, we've offered it to another courier." };
}

tripFor(orderId: string): Trip | undefined {
  return [...this.trips.values()].find((t) => t.orderIds.includes(orderId));
}
```
Orders go back to `READY` with their original `readyAt`, so `dispatchReady` re-offers them first on the next tick.

**Talking points**
- **Too late = after pickup.** At that point it's a handover, not a decline, and needs support.
- **Don't bounce it back** to the decliner. The exclusion is per order, not permanent.
- **What if nobody else is eligible?** In the simulation, after Priya declines a Downtown→Midtown order, *no one else* is approved for both zones, so it sits there forever. Name that: escalate to a dispatcher after N minutes, or let the decliner be re-offered, and tell the customer.
- **Courier UX:** should declining hurt their acceptance rate? Some reasons (unsafe, vehicle broken) shouldn't. Store `reason` so it can be distinguished.
- The courier's location doesn't change. They declined before moving, which is an approximation worth stating.
