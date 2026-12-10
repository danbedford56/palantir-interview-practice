# Set 5, 2B: Customer tracking message (model answer)

Add `tripFor` to `Dispatcher` (if you haven't already):
```ts
tripFor(orderId: string): Trip | undefined {
  return [...this.trips.values()].find((t) => t.orderIds.includes(orderId));
}
```

Add to `DeliveryPlatform`:
```ts
trackingMessage(orderId: string): string {
  const order = this.orders.get(orderId);
  const restaurant = this.city.restaurant(order.restaurantId);
  const courier = order.courierId ? this.roster.get(order.courierId) : undefined;
  const how: Record<Vehicle, string> = { BIKE: "bike", SCOOTER: "scooter", CAR: "car" };
  const eta = this.dispatcher.tripFor(orderId)?.drops.find((d) => d.orderId === orderId)?.at;
  const etaText = eta === undefined ? "" : ` Arriving around ${this.clock.format(eta)}.`;
  const lateBy = eta === undefined ? 0 : eta - order.promisedBy;
  const sorry = lateBy > 0 ? ` That's about ${lateBy} min later than we promised, sorry.` : "";

  switch (order.status) {
    case "PLACED":
      return `${restaurant.name} is preparing your order (ready around ${this.clock.format(order.readyAt)}).`;
    case "READY":
      return "Your food is ready and we're finding a courier nearby.";
    case "ASSIGNED":
      return `${courier!.name} is heading to ${restaurant.name} by ${how[courier!.profile.vehicle]}.${etaText}${sorry}`;
    case "PICKED_UP":
      return `${courier!.name} has your order and is on the way.${etaText}${sorry}`;
    case "DELIVERED":
      return `Delivered at ${this.clock.format(order.deliveredAt!)}. Enjoy!`;
    case "CANCELLED":
      return "This order was cancelled.";
  }
}
```
Sample: `Priya is heading to Noodle Bar by bike. Arriving around 14:00.`

**Talking points**
- The `switch` over the `OrderStatus` union with no `default` is **exhaustive**. With `strict`, TypeScript errors if a new status is added and not handled. Say this aloud.
- **Proactively admit lateness** with a number and an apology. Customers forgive late more than they forgive surprise.
- **Privacy:** first name only, no courier location history, and **never mention other customers** in a batched trip (don't say "Priya is delivering 2 other orders first").
- The ETA comes from the trip plan, which is a simulation estimate. Say "around".
- `READY` while nobody is assigned for a long time ("finding a courier") should escalate. Pair this with 2A's stuck-order case.
