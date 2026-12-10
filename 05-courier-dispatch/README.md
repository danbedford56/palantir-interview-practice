# Set 5: Courier Dispatch

File: `courier-dispatch.ts` (about 570 lines). Run it with `node courier-dispatch.ts`.

A food-delivery platform matches ready restaurant orders to couriers. Couriers are onboarded with a vehicle and then approved for zones one at a time; they may only be sent within zones they're approved for. Orders from the same restaurant can be batched into one trip.

Don't open anything in `solutions/` until you've attempted the matching part.

---

## Part 1: Find the bug (20–25 min)

> **From the courier support team:**
> "Jess rides a scooter and is only approved for Riverside and Downtown,
> yet she got sent to an airport hotel. Priya's on a bike and got sent to
> Riverside, which she's never been approved for. Several couriers are
> reporting offers outside their zones. Weirdly, Tunde, who transferred in
> from another city, says he's never had a problem."

Find the root cause, explain it, make the smallest fix, and re-run. Be ready to explain why Tunde is unaffected.

**Hard mode:** skip the quote. Compare the dispatch log with the onboarding at the bottom of the file.

Solution: `solutions/1-bug.md`

---

## Part 2: Implement a small feature (pick one, 20–25 min)

### 2A: Courier declines an offer
Couriers sometimes can't take a trip (flat tyre, too far, end of shift). Let them decline, and re-offer the order to someone else.
- When is it too late to decline?
- How do you avoid offering the same order straight back to the courier who declined?
- What if nobody else can take it?

Solution: `solutions/2A-decline.md`

### 2B: Customer tracking message
Customers want to know where their food is. Produce the message for the tracking screen.
- What does each order status look like to a hungry customer?
- What should you say when it's going to be late?
- What should you not reveal?

Solution: `solutions/2B-tracking.md`

### 2C: Customer cancels an order
- When can a customer cancel freely, when do they need support, and when is it too late?
- What happens to the courier's trip if it was batched with someone else's order?

Solution: `solutions/2C-cancel-order.md`
