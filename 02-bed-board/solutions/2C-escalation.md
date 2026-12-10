# Set 2, 2C: Boarding escalation (model answer)

Change `AdmissionQueue.waiting` to take the current time:
```ts
/**
 * Waiting patients, most acute first (acuity 1 is most urgent), then longest wait.
 * Anyone boarding for BOARDING_ALERT_MINUTES or more is moved up one acuity level (never above 1).
 */
waiting(now?: number): Patient[] {
  const effective = (p: Patient) =>
    now !== undefined && now - p.admitDecisionAt >= BOARDING_ALERT_MINUTES ? Math.max(1, p.acuity - 1) : p.acuity;
  return [...this.patients.values()]
    .filter((p) => p.status === "WAITING")
    .sort((a, b) => effective(a) - effective(b) || a.admitDecisionAt - b.admitDecisionAt);
}
```
And in `BedBoard.placeWaiting`:
```ts
for (const patient of this.queue.waiting(this.clock.now())) {
```

**Talking points**
- **Keep the true acuity.** Only the *sort key* changes, and the patient record is untouched. Clinical acuity is a clinical judgement, and software shouldn't overwrite it.
- **Bounded bump.** One level, never above 1, so a long-waiting acuity-4 patient can tie an acuity-3 but never jump ahead of an acuity-1 or 2. Ask whether that's what leadership wants.
- **This is a policy, so it needs clinical sign-off.** Say who would agree to it (CNO, bed management committee).
- **Make it visible.** Show "escalated" on the huddle board, otherwise staff will think the queue order is broken.
- Why `now?` is optional: existing callers such as the Reporter keep working unchanged. Mention backward compatibility.
- Escalation does nothing if there are no suitable beds. The real fix for long boarding is capacity, so say that too.
