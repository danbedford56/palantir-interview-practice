# Set 2: Hospital Bed Board

File: `bed-board.ts` (about 560 lines). Run it with `node bed-board.ts`.

A hospital's Emergency Department (ED) admits patients who then wait ("board") until an inpatient bed is ready. The system matches patients to beds using clinical rules, tracks cleaning between patients, and prints a board for the bed-flow huddle.

Don't open anything in `solutions/` until you've attempted the matching part.

---

## Part 1: Find the bug (20–25 min)

> **From the house supervisor:**
> "Today was awful. 5 East had clean, empty beds all morning, but medical
> patients sat in the ED for six or seven hours. Then, right after lunch,
> everyone got a bed at the same moment. Nursing says this keeps happening
> on days when ICU is full. Is the system doing this?"

Find the root cause, explain it before touching anything, make the smallest fix, and re-run to prove it. Then say whether anything else in the file looks similar but is actually fine.

**Hard mode:** skip the quote. Run it, read both huddles, and work out what's wrong.

Solution: `solutions/1-bug.md`

---

## Part 2: Implement a small feature (pick one, 20–25 min)

Talk through the users first: who uses this, what they see, and what happens in the awkward cases.

### 2A: Block and unblock a bed
A charge nurse needs to take a bed out of service (broken bed motor, failed oxygen outlet) and put it back later.
- What should happen if the bed is occupied, being cleaned, or already blocked?
- What does the nurse see when it works, and when it doesn't?
- Should a reason be required?

Solution: `solutions/2A-block-bed.md`

### 2B: Waiting-room display
Families in the ED waiting room keep asking the front desk for updates. Produce the lines for a screen in the waiting room.
- What can you show on a public screen, and what must you never show?
- How do you word long waits without causing panic?

Solution: `solutions/2B-waiting-room.md`

### 2C: Boarding escalation
Leadership wants patients who've boarded for 4+ hours to get priority.
- How much priority? Could they jump ahead of someone sicker?
- Who has to agree to this rule, and how would staff know a patient was escalated?

Solution: `solutions/2C-escalation.md`
