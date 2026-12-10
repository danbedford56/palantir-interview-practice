# Set 3, 2B: "Why isn't this aircraft released?" (model answer)

Add to `MaintenanceControl`:
```ts
whyNotReleased(tail: string): string {
  const aircraft = this.fleet.get(tail);
  if (aircraft.status === "RELEASED") return `${tail} was released at ${this.clock.format(aircraft.releasedAt)}`;
  const reasons = this.book.openFor(tail).flatMap((wo) => {
    const blocking = wo.tasks.filter((t) => t.status !== "SIGNED_OFF");
    if (blocking.length === 0) return [`${wo.id} "${wo.title}": all tasks signed off, waiting for close-out`];
    return blocking.map((t) => `${wo.id} "${t.description}": ${this.blockingReason(t)}`);
  });
  const header = `${tail} (${aircraft.flight} at ${this.clock.format(aircraft.departureAt)}) is not released:`;
  return [header, ...reasons.map((r) => `  - ${r}`)].join("\n");
}

private blockingReason(task: Task): string {
  switch (task.status) {
    case "AWAITING_PARTS":
      return `waiting for ${task.partQty} x ${task.partNumber}, none in stores`;
    case "IN_WORK":
      return `${this.crew.get(task.technicianId!).name} is on it, due ${this.clock.format(this.crew.get(task.technicianId!).busyUntil)}`;
    case "AWAITING_INSPECTION":
      return `work done, needs an RII buy-back by an inspector other than ${this.crew.get(task.technicianId!).name}`;
    case "OPEN":
      return `not started, needs a free ${task.skill} technician`;
    default:
      return task.status;
  }
}
```
Sample output at 02:00:
```
N321 (XA215 at 06:10) is not released:
  - WO-002 "Borescope #2 engine HPC stages 1-3": work done, needs an RII buy-back by an inspector other than Marcus
  - WO-003 "Check and adjust elevator trim cable tension": work done, needs an RII buy-back by an inspector other than Dana
```

**Talking points**
- **Lead with what the controller can act on:** a part (call stores or swap aircraft), a person (move a tech), an inspection (find an inspector), or paperwork (close-out).
- The "all tasks signed off, waiting for close-out" line would have made the Part 1 bug obvious to ops. Point that out: good observability shortens incidents.
- Use task descriptions, not just IDs, but keep the IDs so the hangar can find them.
- Returning a `string` is quick. A structured `{ blocker: "PARTS" | "PEOPLE" | ..., detail }` list would let a UI colour-code it. Name the trade-off.
- Could extend: compare the earliest possible release with `departureAt` and say "will miss departure; consider an aircraft swap".
