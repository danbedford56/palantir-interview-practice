# Set 3, 2A: Defer a task (model answer)

Types:
```ts
type TaskStatus = "OPEN" | "AWAITING_PARTS" | "IN_WORK" | "AWAITING_INSPECTION" | "SIGNED_OFF" | "DEFERRED";
// on Task:
deferral?: { reason: string; approvedBy: string; dueAt: number };
```

`WorkOrderBook.sweepClosed` must treat deferred tasks as done:
```ts
wo.tasks.every((t) => t.status === "SIGNED_OFF" || t.status === "DEFERRED")
```

Add to `MaintenanceControl`:
```ts
deferTask(taskId: string, reason: string, approverId: string, dueInHours: number): { ok: boolean; message: string } {
  const task = this.book.openTasks().find((t) => t.id === taskId);
  if (!task) return { ok: false, message: `${taskId} is not on an open work order` };
  if (task.requiresInspection) {
    return { ok: false, message: `${taskId} is a Required Inspection Item and cannot be deferred` };
  }
  if (task.status === "IN_WORK" || task.status === "SIGNED_OFF") {
    return { ok: false, message: `${taskId} is ${task.status}; only work that hasn't started can be deferred` };
  }
  const approver = this.crew.get(approverId);
  if (!approver.inspector) return { ok: false, message: `${approver.name} is not authorised to approve deferrals` };

  const dueAt = this.clock.now() + dueInHours * 60;
  task.status = "DEFERRED";
  task.deferral = { reason, approvedBy: approver.id, dueAt };
  this.log.warn("control", `${taskId} deferred by ${approver.name} for ${dueInHours}h: ${reason}`);
  return { ok: true, message: `${taskId} deferred. The aircraft can fly, but this must be fixed within ${dueInHours}h` };
}
```
Try it: open a non-RII cabin WO on N455 (for example, a reading light needing a part that isn't in stock) and defer it with Dana as approver. The WO closes; N455 is still held by its fuel pump.

**Talking points**
- **Safety rules are hard refusals.** RII items aren't deferrable. A real system would check the item against the aircraft's Minimum Equipment List (MEL), so mention that a `melReference` should be required.
- **Approval is a separate role** (inspector), not whoever clicked the button. Audit who approved it and why.
- **Deferred ≠ fixed.** The departure board and the aircraft record should show open deferrals, and someone must be alerted before `dueAt`. Mention a daily "deferrals expiring" report.
- If a part was already issued for a deferred task, it should go back to stores. That's an edge case to name.
- The message tells the user what it *means* ("can fly, must be fixed within 72h"), not just "status = DEFERRED".
