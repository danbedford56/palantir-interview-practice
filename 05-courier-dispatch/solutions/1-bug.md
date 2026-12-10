# Set 5, Part 1: The bug (SPOILER)

.

.

.

.

.

---

**Where:** `CourierRoster.register` (around line 184), together with `DEFAULT_PROFILE` (line 81) and `approveZone`.

```ts
const DEFAULT_PROFILE: CourierProfile = { vehicle: "BIKE", maxOrders: 2, zones: [] };
...
profile: { ...DEFAULT_PROFILE, ...overrides },   // shallow copy
...
courier.profile.zones.push(zone);                 // in approveZone
```

**Why:** Spread (`...`) makes a **shallow** copy. `vehicle` and `maxOrders` are primitives, so they're copied. `zones` is an array, so every courier registered *without* their own `zones` gets a reference to the **same array** as `DEFAULT_PROFILE.zones`. When `approveZone` pushes into it, every such courier, and the default itself, gains that zone. After onboarding, Priya, Marco and Jess all share `[DOWNTOWN, MIDTOWN, UNIVERSITY, AIRPORT, RIVERSIDE]`.

**Why Tunde is fine:** he was registered with `zones: [...]` in `overrides`, so the spread replaced the shared array with his own one.

**Fix:**
```ts
profile: { ...DEFAULT_PROFILE, ...overrides, zones: [...(overrides.zones ?? DEFAULT_PROFILE.zones)] },
```
(`structuredClone(DEFAULT_PROFILE)` before applying overrides also works. Also consider `Object.freeze` / `readonly string[]` on the default, so a mutation like this fails loudly.)

**Expected after the fix:**
```
ORD-002  Noodle Bar  DOWNTOWN -> AIRPORT    Marco (CAR)     LATE by 14 min
ORD-005  Taco Town   MIDTOWN  -> DOWNTOWN   Priya (BIKE)    LATE by 2 min
ORD-006  Green Bowl  RIVERSIDE-> DOWNTOWN   Jess (SCOOTER)  on time
ORD-007  Noodle Bar  DOWNTOWN -> UNIVERSITY Marco (CAR)     LATE by 22 min
```
**Note: late orders go from 2 to 3 after the fix.** That's correct. The bug was "helping" by using couriers who weren't allowed to go there. Saying this aloud is a great product moment: "the fix makes the lateness metric worse; that's a supply problem (only Marco can do the airport), not a reason to keep the bug."

**Red herrings (correct code)**

| Where | Why it looks wrong | Why it's fine |
|---|---|---|
| `distanceKm` returns 0.5 for same zone, × 1.3 otherwise | Magic numbers | Deliberate: intra-zone trips aren't zero, and roads aren't straight lines. |
| `travelMinutes` uses `Math.ceil` + `MIN_LEG_MINUTES` | Rounding bug? | Rounds up and applies a floor for parking and handover. Reasonable. |
| `o.readyAt - first.readyAt <= BATCH_WINDOW_MINUTES` | Negative values? | `ready` is sorted ascending, so the difference is ≥ 0 for later orders. |
| Sort tiebreak `a.deliveries - b.deliveries` | Backwards? | Fewest deliveries first spreads work fairly. That's what the comment says. |
| Drops sorted nearest-first each loop | Greedy | It's a heuristic, but correct for 1–3 drops. |
| `goOnline` throws if no zones | Harsh? | Correct guard, and also why the shared array was hidden: nobody ever had zero zones. |
