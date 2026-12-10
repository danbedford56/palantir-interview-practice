# Set 1: Extra bug variants for re-runs (SPOILERS for new bugs)

.

.

.

.

.

---

Re-break the code in a different place and have a friend (or future you) hunt for it:
- In `isPickingComplete`, drop `|| t.status === "SHORT"`. Requests with a short pick never stage: REQ-001 gets stuck in PICKING, and the simulation crashes with "Expected a shipment to SOUTH". Practice tracing a crash back to the real cause.
- In `tick()`, change `<=` to `<`. Trucks come back one tick late (subtle, may need a custom scenario).
- In `completeTask`, use `allocatedQty: line.allocatedQty` (forget the `- shortfall`). Allocated no longer matches picked, which is a reporting-only bug.
- In `reserve`, sort ascending instead of descending. This isn't a bug, just worse consolidation. Good practice at saying "this changes behaviour, but is it wrong?"
