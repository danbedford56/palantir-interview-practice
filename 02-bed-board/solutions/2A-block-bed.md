# Set 2, 2A: Block and unblock a bed (model answer)

Add an optional field to `Bed`:
```ts
blockedReason?: string;
```

Add to `BedBoard`:
```ts
blockBed(bedId: string, reason: string): { ok: boolean; message: string } {
  const bed = this.census.bed(bedId);
  if (bed.status === "OCCUPIED") {
    return { ok: false, message: `${bedId} has a patient in it. Move or discharge them first.` };
  }
  if (bed.status === "DIRTY" || bed.status === "CLEANING") {
    return { ok: false, message: `${bedId} is being cleaned. Block it once EVS has finished.` };
  }
  if (bed.status === "BLOCKED") return { ok: false, message: `${bedId} is already blocked: ${bed.blockedReason}` };
  bed.status = "BLOCKED";
  bed.blockedReason = reason;
  this.log.warn("board", `${bedId} blocked: ${reason}`);
  return { ok: true, message: `${bedId} blocked. It won't be offered to patients until unblocked.` };
}

unblockBed(bedId: string): { ok: boolean; message: string } {
  const bed = this.census.bed(bedId);
  if (bed.status !== "BLOCKED") return { ok: false, message: `${bedId} isn't blocked (it's ${bed.status}).` };
  bed.status = "AVAILABLE";
  bed.blockedReason = undefined;
  this.log.info("board", `${bedId} unblocked`);
  return { ok: true, message: `${bedId} is back in service and will be used on the next placement cycle.` };
}
```

No change is needed in `findBed`: it only looks at `AVAILABLE` beds, so blocked beds are skipped automatically. Say that aloud, because it shows you checked.

**Talking points**
- **Return a result, don't throw.** A nurse tapping "block" on an occupied bed isn't a programmer error.
- **Why refuse while cleaning?** `EvsService.finish` sets the bed to `AVAILABLE`, which would silently undo the block. Allowing it would mean changing `finish` to respect `BLOCKED`. That's a fine alternative; name the trade-off.
- **Require a reason.** It's for the audit trail and so the next shift knows why. You could also add an expected fix time.
- Show the reason on the huddle board (`BLOCKED (bed motor broken)`) so nobody unblocks it by accident.
- Should blocking count against staffed capacity? No, because it's not occupied. Worth a sentence.
