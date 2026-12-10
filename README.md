# Debug-and-Extend Practice Pack (5 sets)

Five mock rounds in the format your friend described: one TypeScript file per set, about 500–600 lines (set 1 is longer). Each has **one hidden logic bug** (not a syntax error) with red herrings, then a **small feature** to build while thinking out loud about the user. Everything works offline.

| Set | Folder | Domain | Lines |
|---|---|---|---|
| 1 | `01-relief-depot/` | Emergency supply depot | ~970 |
| 2 | `02-bed-board/` | Hospital ED bed placement | ~560 |
| 3 | `03-line-maintenance/` | Overnight aircraft maintenance | ~510 |
| 4 | `04-build-orchestrator/` | Data pipeline builds | ~600 |
| 5 | `05-courier-dispatch/` | Food delivery dispatch | ~570 |

Every set is a different *kind* of bug, so doing one doesn't give the others away.

## Setup (do this BEFORE the flight)

1. Install **Node.js 22.6 or newer**. Node 23.6+ is easiest, since it runs `.ts` files directly. Check with `node --version`.
2. Run each set once to make sure it works, for example:

   ```bash
   node 02-bed-board/bed-board.ts
   ```

   On Node 22.6–23.5, add `--experimental-strip-types` after `node`.
3. Optional type checking: `npm install -g typescript` while online, then offline:

   ```bash
   tsc --noEmit --strict --target es2022 --skipLibCheck 02-bed-board/bed-board.ts
   ```

   Check one file at a time. Each set is a standalone script, so checking several together reports duplicate names.

## How each set is laid out

```
0N-name/
  name.ts              the code, which you edit
  README.md            the scenario, the bug report, and feature options (no spoilers)
  solutions/
    1-bug.md           the bug, why it happens, the fix, the red herrings
    2A-....md          model answer for feature 2A only
    2B-....md          model answer for feature 2B only
    2C-....md          model answer for feature 2C only
```
Each solution file stands alone, so you can check one without spoiling the rest. Bug files start with spoiler padding.

## Ground rules (simulate the real thing)

- **Think out loud** the whole time. On a plane, mutter it or type it into a notes file. Narrate what you're reading, what you suspect, and why you're ruling things out.
- No AI and no internet. Use `console.log` and re-run as much as you like.
- **Part 1, about 20–25 min:** find the bug, **explain it before fixing it**, make the smallest fix, and re-run to prove it.
- **Part 2, about 20–25 min:** pick one feature. Spend the first 3–5 minutes on the user (who, what they see, edge cases, error or message) before writing code. Most answers are 10–40 lines.
- Save the other two features in each set for re-runs, which gives you 15 feature drills in total.

## A generic bug-hunting routine (no spoilers)

1. Read the header comment and the type definitions first. The statuses tell you the state machine.
2. Run it. Compare the output with the bug report: what *should* the output have said?
3. Find the code that produces the wrong value and work backwards: who sets it, and on which paths?
4. Distrust comments that justify unusual code, and check that doc comments match what the code actually does.
5. For each suspicious line, decide "bug or deliberate?" out loud, and say why.
6. After the fix, re-run, and ask: "Could the same mistake exist anywhere else?"

## Debrief after each set

- How long did the bug take? What sent you down the wrong path?
- Did you explain the cause before changing code?
- Did you raise edge cases and trade-offs aloud, or just code?
