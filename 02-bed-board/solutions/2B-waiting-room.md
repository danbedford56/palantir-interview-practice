# Set 2, 2B: Waiting-room display (model answer)

Add to `BedBoard`:
```ts
waitingRoomLines(): string[] {
  const area: Record<BedType, string> = {
    ICU: "intensive care", TELEMETRY: "a heart-monitoring ward", MED_SURG: "a ward", PEDS: "the children's ward",
  };
  const now = this.clock.now();
  return this.queue.waiting().map((p) => {
    const waited = now - p.admitDecisionAt;
    const initials = p.name.split(" ").map((part) => part[0]).join(".") + ".";
    const where = area[p.age < ADULT_AGE ? "PEDS" : p.needs];
    const note = waited >= BOARDING_ALERT_MINUTES
      ? "The bed manager is working on this as a priority."
      : "Staff will let you know as soon as it's ready.";
    return `${initials} (ref ${p.mrn.slice(-4)}): waiting for a bed on ${where}, ` +
      `${Math.floor(waited / 60)}h ${waited % 60}m so far. ${note}`;
  });
}
```
Sample: `R.S. (ref 2004): waiting for a bed on intensive care, 0h 15m so far. Staff will let you know as soon as it's ready.`

**Talking points**
- **Privacy first.** No full names, no acuity, no diagnosis or isolation status. Initials plus a short reference number is a common pattern. Ideally families get a reference card, and you'd say so.
- `Record<BedType, string>` makes the compiler force you to write a label for every bed type.
- Use plain words ("heart-monitoring ward", not "TELEMETRY"/"4W").
- **Don't promise times you can't keep.** There's no reliable ETA, so show elapsed time instead.
- Order matters: the queue is sorted by acuity, so a public screen implicitly reveals who's sicker. Sorting the display by reference number or arrival time would be better. That's a strong point to raise.
- Should ICU patients appear at all? Their families may get a personal update instead. Ask the stakeholder.
