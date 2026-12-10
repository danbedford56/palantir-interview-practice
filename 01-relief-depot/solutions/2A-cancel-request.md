# Set 1, 2A: Cancel a request (model answer)

```ts
// PickPlanner
/** Release open reservations and put already-picked stock back on the shelf. */
cancelTasksFor(requestId: string): void {
  for (const task of this.tasksFor(requestId)) {
    if (task.status === "OPEN") {
      this.inventory.release(task.skuCode, task.location, task.qty);
      task.status = "CANCELLED";
    } else if ((task.status === "DONE" || task.status === "SHORT") && task.pickedQty > 0) {
      this.inventory.receive(task.skuCode, task.location, task.pickedQty);
    }
  }
}

// DepotOperations
cancelRequest(requestId: string, reason: string): { ok: boolean; message: string } {
  const request = this.requests.get(requestId);
  const closed: RequestStatus[] = ["DISPATCHED", "DELIVERED", "DELIVERY_EXCEPTION", "CANCELLED"];
  if (closed.includes(request.status)) {
    return { ok: false, message: `${requestId} is ${request.status} and can no longer be cancelled` };
  }
  const busy = this.planner.tasksFor(requestId).filter((t) => t.status === "IN_PROGRESS");
  if (busy.length > 0) {
    const who = busy.map((t) => t.assignee).join(", ");
    return { ok: false, message: `${who} is picking for ${requestId} right now; try again in a few minutes` };
  }
  this.planner.cancelTasksFor(requestId);
  this.requests.update(requestId, { status: "CANCELLED" });
  this.requests.addNote(requestId, `Cancelled: ${reason}`);
  this.ctx.log.info("requests", `${requestId} cancelled (${reason})`);
  return { ok: true, message: `${requestId} cancelled; reserved stock returned to the depot` };
}
```

**UX/design talking points**
- **Return a result, don't throw**, for expected refusals. A coordinator pressing "Cancel" on a dispatched request isn't an exceptional situation. Reserve exceptions for programmer errors such as an unknown ID.
- **The message says *why* and *what to do next*** ("try again in a few minutes"), not just "failed".
- **Requiring a reason** gives you an audit trail, and ops will want to know why supplies got pulled back.
- **IN_PROGRESS**: refuse, or flag it and let the picker finish and then cancel? Refusing is simplest. Mention the alternative.
- **Already picked**: putting stock back via `receive` is simple, but in reality someone has to walk it back to the bin. You could create a "put-away" task instead. Name it, don't build it.
- **After DISPATCHED**: cancelling would need a "recall/return" flow. That's out of scope, so say so.
- **Should cancelling free stock for others immediately?** Yes, so call out that it could be followed by `allocator.run()` to give the stock to waiting requests (ties into 2B).
- A cancelled request still shows `allocatedQty` in the report. Should it be zeroed? Discuss.
