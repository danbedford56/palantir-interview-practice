# Set 4, 2C: Tell downstream owners (model answer)

Add to `DatasetCatalog`, reusing the unused `downstreamOf`:
```ts
/** Every dataset downstream of `path`, grouped by owner. */
impactOf(path: string): Map<string, string[]> {
  const byOwner = new Map<string, string[]>();
  const seen = new Set<string>();
  const stack = [path];
  while (stack.length > 0) {
    for (const d of this.downstreamOf(stack.pop()!)) {
      if (seen.has(d.path)) continue;
      seen.add(d.path);
      stack.push(d.path);
      byOwner.set(d.owner, [...(byOwner.get(d.owner) ?? []), d.path]);
    }
  }
  return byOwner;
}
```

In `JobLifecycle.fail`, call `this.notifyImpact(job, error);` after `cancelDownstream`, and add:
```ts
private notifyImpact(job: Job, error: string): void {
  const failing = this.catalog.get(job.dataset);
  const age = failing.lastBuiltAt === undefined
    ? "never been built"
    : `last refreshed ${Math.round((this.clock.now() - failing.lastBuiltAt) / 60)}h ago`;
  for (const [owner, paths] of this.catalog.impactOf(job.dataset)) {
    this.log.warn(
      "notify",
      `@${owner}: ${paths.join(", ")} won't refresh because ${job.dataset} (owned by @${failing.owner}) ` +
        `failed: ${error}. Its data was ${age}. No action needed from you; we'll tell you when it's fixed.`,
    );
  }
}
```
Sample: `@finance-data: /model/customer_ltv won't refresh because /clean/payments (owned by @finance-data) failed: column 'amount_usd' not found. Its data was last refreshed 19h ago. ...` (the exact hours depend on whether you've fixed Part 1)

**Talking points**
- **Use the whole lineage, not just this build.** Someone's dashboard may depend on the failed dataset even if it wasn't part of this build. That's why it walks the catalog, not `job.dependents`.
- **One message per owner**, listing all their affected datasets, instead of N messages. Avoid alert fatigue.
- **Say what it means for them** (how stale their data is) and **who owns the fix**, and explicitly say whether they need to act.
- Deduplicate across retries and across builds, so the same failure isn't announced 5 times. The owner of the failing dataset should get a different message ("your job failed, here's the error").
- A real system would send to Slack/email. Here, logging is the stand-in, so say so.
