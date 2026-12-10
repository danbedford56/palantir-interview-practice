# Set 3, 2C: Estimated release time (model answer)

Add to `Stores`:
```ts
private readonly etas = new Map<string, number>();

expect(partNumber: string, hhmm: string): void {
  this.etas.set(partNumber, parseTime(hhmm));
}

eta(partNumber: string): number | undefined {
  return this.etas.get(partNumber);
}
```

Add to `MaintenanceControl`:
```ts
/** Rough release estimate: wait for the latest part, then do remaining work back-to-back, plus 30 min for any RII. */
estimatedRelease(tail: string): number | undefined {
  const now = this.clock.now();
  const remaining = this.book.openFor(tail).flatMap((wo) => wo.tasks).filter((t) => t.status !== "SIGNED_OFF");
  let start = now;
  for (const t of remaining.filter((t) => t.status === "AWAITING_PARTS")) {
    const eta = this.stores.eta(t.partNumber!);
    if (eta === undefined) return undefined;
    start = Math.max(start, eta);
  }
  const work = remaining.reduce((sum, t) => {
    if (t.status === "IN_WORK") return sum + Math.max(0, this.crew.get(t.technicianId!).busyUntil - now);
    if (t.status === "AWAITING_INSPECTION") return sum;
    return sum + t.minutes;
  }, 0);
  const inspection = remaining.some((t) => t.requiresInspection) ? 30 : 0;
  return start + work + inspection;
}
```

In `printDepartureBoard`:
```ts
const est = a.status === "RELEASED" ? undefined : this.estimatedRelease(a.tail);
const state =
  a.status === "RELEASED" ? "ON TIME"
  : est === undefined ? "DELAYED - MAINTENANCE (no estimate yet)"
  : `DELAYED - est. release ${this.clock.format(est)}`;
```
With `mc.stores.expect("FP-77", "05:45")` the board shows `XA330 N455 DELAYED - est. release 09:15`.

**Talking points**
- **Say how the estimate is built.** It's pessimistic: work is summed serially, but two techs could work in parallel. Optimistic estimates that slip are worse for ops than honest, padded ones.
- **"No estimate" is a valid, explicit state.** Never show a made-up time.
- The 30 min inspection buffer is a magic number. It should be a named constant, ideally learned from history.
- Who consumes this? Ops needs the time; passengers need "new departure time", which also depends on crew duty limits and gate availability. Scope it.
- Bonus: if `est > departureAt` by a lot, suggest a tail swap. That's the decision ops actually has to make.
