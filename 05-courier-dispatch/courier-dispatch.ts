// =============================================================================
// Courier Dispatch: Food Delivery
// -----------------------------------------------------------------------------
// Matches ready restaurant orders to couriers in a city split into zones.
//
//   1. Customers place orders; each restaurant gives a ready time.
//   2. Couriers are onboarded with a vehicle, then approved for zones one at a
//      time after a check-ride. They may only work zones they're approved for.
//   3. The Dispatcher groups ready orders from the same restaurant into trips
//      and offers each trip to the best eligible courier (fastest to the
//      restaurant, then whoever has done the fewest deliveries).
//   4. Couriers pick up and drop off; the trip timeline is simulated.
//   5. The Reporter shows deliveries, lateness and courier utilisation.
//
// Run:  node courier-dispatch.ts                               (Node 23.6+)
//       node --experimental-strip-types courier-dispatch.ts    (Node 22.6+)
// =============================================================================

// ---- Domain types -----------------------------------------------------------

type Vehicle = "BIKE" | "SCOOTER" | "CAR";
type OrderStatus = "PLACED" | "READY" | "ASSIGNED" | "PICKED_UP" | "DELIVERED" | "CANCELLED";
type CourierStatus = "OFFLINE" | "IDLE" | "ON_TRIP";

interface Zone { code: string; name: string; x: number; y: number } // centroid in km

interface Restaurant {
  id: string;
  name: string;
  zone: string;
}

interface Order {
  id: string;
  restaurantId: string;
  customer: string;
  dropoffZone: string;
  status: OrderStatus;
  placedAt: number;
  readyAt: number;
  promisedBy: number;
  courierId?: string;
  pickedUpAt?: number;
  deliveredAt?: number;
}

interface CourierProfile {
  vehicle: Vehicle;
  maxOrders: number;
  zones: string[];
}

interface Stop { orderId: string; zone: string; at: number }

interface Trip {
  id: string;
  courierId: string;
  restaurantId: string;
  orderIds: string[];
  pickupAt: number;
  drops: Stop[];
  km: number;
}

interface Courier {
  id: string;
  name: string;
  status: CourierStatus;
  profile: CourierProfile;
  location: string;
  currentTripId?: string;
  deliveries: number;
  kmTravelled: number;
}

const SPEED_KMH: Record<Vehicle, number> = { BIKE: 14, SCOOTER: 25, CAR: 32 };
const MIN_LEG_MINUTES = 4; // parking, stairs, handover
const PROMISE_MINUTES = 45;
const BATCH_WINDOW_MINUTES = 5;

const DEFAULT_PROFILE: CourierProfile = { vehicle: "BIKE", maxOrders: 2, zones: [] };

// ---- Infrastructure ---------------------------------------------------------

class Clock {
  private minutes = 11 * 60 + 30;

  now(): number {
    return this.minutes;
  }

  advance(mins: number): void {
    if (mins < 0) throw new Error("Clock cannot go backwards");
    this.minutes += mins;
  }

  format(t: number = this.minutes): string {
    return `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  }
}

class UniqueIdGenerator {
  private readonly counters = new Map<string, number>();

  next(prefix: string): string {
    const n = (this.counters.get(prefix) ?? 0) + 1;
    this.counters.set(prefix, n);
    return `${prefix}-${String(n).padStart(3, "0")}`;
  }
}

class EventLog {
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  info(source: string, message: string): void {
    console.log(`${this.clock.format()} [INFO] ${source.padEnd(8)} ${message}`);
  }

  warn(source: string, message: string): void {
    console.log(`${this.clock.format()} [WARN] ${source.padEnd(8)} ${message}`);
  }
}

// ---- City -------------------------------------------------------------------

class CityMap {
  private readonly zones = new Map<string, Zone>();
  private readonly restaurants = new Map<string, Restaurant>();

  addZone(zone: Zone): void {
    this.zones.set(zone.code, zone);
  }

  addRestaurant(restaurant: Restaurant): void {
    this.zone(restaurant.zone);
    this.restaurants.set(restaurant.id, restaurant);
  }

  zone(code: string): Zone {
    const zone = this.zones.get(code);
    if (!zone) throw new Error(`Unknown zone ${code}`);
    return zone;
  }

  restaurant(id: string): Restaurant {
    const restaurant = this.restaurants.get(id);
    if (!restaurant) throw new Error(`Unknown restaurant ${id}`);
    return restaurant;
  }

  /** Straight-line distance between zone centroids, plus 30% for real streets. */
  distanceKm(from: string, to: string): number {
    if (from === to) return 0.5;
    const a = this.zone(from);
    const b = this.zone(to);
    return Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 1.3 * 10) / 10;
  }

  travelMinutes(from: string, to: string, vehicle: Vehicle): number {
    const minutes = (this.distanceKm(from, to) / SPEED_KMH[vehicle]) * 60;
    return Math.max(MIN_LEG_MINUTES, Math.ceil(minutes));
  }
}

// ---- Couriers ---------------------------------------------------------------

class CourierRoster {
  private readonly couriers = new Map<string, Courier>();
  private readonly log: EventLog;

  constructor(log: EventLog) {
    this.log = log;
  }

  register(id: string, name: string, overrides: Partial<CourierProfile> = {}): Courier {
    const courier: Courier = {
      id,
      name,
      status: "OFFLINE",
      profile: { ...DEFAULT_PROFILE, ...overrides },
      location: "",
      deliveries: 0,
      kmTravelled: 0,
    };
    this.couriers.set(id, courier);
    this.log.info("roster", `${name} registered (${courier.profile.vehicle}, up to ${courier.profile.maxOrders} orders)`);
    return courier;
  }

  /** Onboarding approves a courier for one zone at a time, after a check-ride there. */
  approveZone(courierId: string, zone: string): void {
    const courier = this.get(courierId);
    if (!courier.profile.zones.includes(zone)) courier.profile.zones.push(zone);
    this.log.info("roster", `${courier.name} approved for ${zone}`);
  }

  goOnline(courierId: string, location: string): void {
    const courier = this.get(courierId);
    if (courier.profile.zones.length === 0) throw new Error(`${courier.name} has no approved zones`);
    courier.status = "IDLE";
    courier.location = location;
    this.log.info("roster", `${courier.name} online in ${location}`);
  }

  get(id: string): Courier {
    const courier = this.couriers.get(id);
    if (!courier) throw new Error(`Unknown courier ${id}`);
    return courier;
  }

  idle(): Courier[] {
    return [...this.couriers.values()].filter((c) => c.status === "IDLE");
  }

  all(): Courier[] {
    return [...this.couriers.values()];
  }
}

// ---- Orders -----------------------------------------------------------------

class OrderBook {
  private readonly orders = new Map<string, Order>();
  private readonly clock: Clock;
  private readonly ids: UniqueIdGenerator;
  private readonly log: EventLog;

  constructor(clock: Clock, ids: UniqueIdGenerator, log: EventLog) {
    this.clock = clock;
    this.ids = ids;
    this.log = log;
  }

  place(restaurantId: string, customer: string, dropoffZone: string, prepMinutes: number): Order {
    const now = this.clock.now();
    const order: Order = {
      id: this.ids.next("ORD"),
      restaurantId,
      customer,
      dropoffZone,
      status: "PLACED",
      placedAt: now,
      readyAt: now + prepMinutes,
      promisedBy: now + PROMISE_MINUTES,
    };
    this.orders.set(order.id, order);
    this.log.info("orders", `${order.id} ${customer} -> ${dropoffZone}, ready ${this.clock.format(order.readyAt)}`);
    return order;
  }

  /** Flip PLACED orders to READY once the kitchen's ready time has passed. */
  refreshReady(): void {
    const now = this.clock.now();
    for (const order of this.orders.values()) {
      if (order.status === "PLACED" && order.readyAt <= now) order.status = "READY";
    }
  }

  get(id: string): Order {
    const order = this.orders.get(id);
    if (!order) throw new Error(`Unknown order ${id}`);
    return order;
  }

  withStatus(status: OrderStatus): Order[] {
    return [...this.orders.values()].filter((o) => o.status === status);
  }

  all(): Order[] {
    return [...this.orders.values()];
  }
}

// ---- Dispatch ---------------------------------------------------------------

class OrderDispatcher {
  private readonly trips = new Map<string, Trip>();
  private readonly unassignable = new Set<string>();
  private readonly clock: Clock;
  private readonly city: CityMap;
  private readonly roster: CourierRoster;
  private readonly orders: OrderBook;
  private readonly ids: UniqueIdGenerator;
  private readonly log: EventLog;

  constructor(clock: Clock, city: CityMap, roster: CourierRoster, orders: OrderBook, ids: UniqueIdGenerator, log: EventLog) {
    this.clock = clock;
    this.city = city;
    this.roster = roster;
    this.orders = orders;
    this.ids = ids;
    this.log = log;
  }

  /** Group ready orders into trips (oldest first) and hand each to the best eligible courier. */
  dispatchReady(): Trip[] {
    const created: Trip[] = [];
    const ready = this.orders.withStatus("READY").sort((a, b) => a.readyAt - b.readyAt);
    const handled = new Set<string>();

    for (const first of ready) {
      if (handled.has(first.id)) continue;
      const batch = ready.filter(
        (o) =>
          !handled.has(o.id) &&
          o.restaurantId === first.restaurantId &&
          o.readyAt - first.readyAt <= BATCH_WINDOW_MINUTES,
      );

      const courier = this.bestCourier(first);
      if (!courier) {
        if (!this.unassignable.has(first.id)) {
          this.unassignable.add(first.id);
          this.log.warn("dispatch", `No eligible courier for ${first.id} yet; will keep trying`);
        }
        continue;
      }
      // Only batch orders this courier is also approved to drop off.
      const load = batch
        .filter((o) => courier.profile.zones.includes(o.dropoffZone))
        .slice(0, courier.profile.maxOrders);
      for (const order of load) handled.add(order.id);
      created.push(this.startTrip(courier, first.restaurantId, load));
    }
    return created;
  }

  /**
   * Eligible: idle, and approved for both the restaurant's zone and the
   * drop-off zone. Best: quickest to the restaurant, then fewest deliveries
   * so far (spreads work fairly across the shift).
   */
  bestCourier(order: Order): Courier | undefined {
    const pickupZone = this.city.restaurant(order.restaurantId).zone;
    const zonesNeeded = [pickupZone, order.dropoffZone];
    const eligible = this.roster
      .idle()
      .filter((c) => zonesNeeded.every((z) => c.profile.zones.includes(z)));

    return eligible.sort(
      (a, b) =>
        this.city.travelMinutes(a.location, pickupZone, a.profile.vehicle) -
          this.city.travelMinutes(b.location, pickupZone, b.profile.vehicle) || a.deliveries - b.deliveries,
    )[0];
  }

  /** Advance every trip: mark pick-ups and drop-offs whose time has come, free couriers at the end. */
  tick(): void {
    const now = this.clock.now();
    for (const trip of this.trips.values()) {
      const courier = this.roster.get(trip.courierId);
      if (courier.currentTripId !== trip.id) continue;

      for (const id of trip.orderIds) {
        const order = this.orders.get(id);
        if (order.status === "ASSIGNED" && trip.pickupAt <= now) {
          order.status = "PICKED_UP";
          order.pickedUpAt = trip.pickupAt;
        }
      }
      for (const stop of trip.drops) {
        const order = this.orders.get(stop.orderId);
        if (order.status === "PICKED_UP" && stop.at <= now) {
          order.status = "DELIVERED";
          order.deliveredAt = stop.at;
          courier.deliveries++;
          const late = order.deliveredAt > order.promisedBy;
          this.log.info("dispatch", `${order.id} delivered by ${courier.name}${late ? " (LATE)" : ""}`);
        }
      }

      const finalStop = trip.drops[trip.drops.length - 1];
      if (finalStop.at <= now) {
        courier.status = "IDLE";
        courier.location = finalStop.zone;
        courier.currentTripId = undefined;
        courier.kmTravelled = Math.round((courier.kmTravelled + trip.km) * 10) / 10;
      }
    }
  }

  allTrips(): Trip[] {
    return [...this.trips.values()];
  }

  /** Plan the route: to the restaurant, wait for the food, then nearest drop-off first. */
  private startTrip(courier: Courier, restaurantId: string, load: Order[]): Trip {
    const now = this.clock.now();
    const vehicle = courier.profile.vehicle;
    const pickupZone = this.city.restaurant(restaurantId).zone;
    const arrive = now + this.city.travelMinutes(courier.location, pickupZone, vehicle);
    const pickupAt = Math.max(arrive, ...load.map((o) => o.readyAt));

    let km = this.city.distanceKm(courier.location, pickupZone);
    let at = pickupAt;
    let here = pickupZone;
    const remaining = [...load];
    const drops: Stop[] = [];
    while (remaining.length > 0) {
      remaining.sort((a, b) => this.city.distanceKm(here, a.dropoffZone) - this.city.distanceKm(here, b.dropoffZone));
      const next = remaining.shift()!;
      at += this.city.travelMinutes(here, next.dropoffZone, vehicle);
      km += this.city.distanceKm(here, next.dropoffZone);
      drops.push({ orderId: next.id, zone: next.dropoffZone, at });
      here = next.dropoffZone;
    }

    const trip: Trip = {
      id: this.ids.next("TRIP"),
      courierId: courier.id,
      restaurantId,
      orderIds: load.map((o) => o.id),
      pickupAt,
      drops,
      km: Math.round(km * 10) / 10,
    };
    this.trips.set(trip.id, trip);
    for (const order of load) {
      order.status = "ASSIGNED";
      order.courierId = courier.id;
    }
    courier.status = "ON_TRIP";
    courier.currentTripId = trip.id;

    const dropList = drops.map((d) => `${d.zone}@${this.clock.format(d.at)}`).join(", ");
    this.log.info(
      "dispatch",
      `${trip.id}: ${courier.name} (${vehicle}) from ${courier.location} -> ${pickupZone} ` +
        `pickup ${this.clock.format(pickupAt)}, drops ${dropList}`,
    );
    return trip;
  }
}

// ---- Reporting --------------------------------------------------------------

class Reporter {
  private readonly clock: Clock;
  private readonly city: CityMap;
  private readonly roster: CourierRoster;
  private readonly orders: OrderBook;

  constructor(clock: Clock, city: CityMap, roster: CourierRoster, orders: OrderBook) {
    this.clock = clock;
    this.city = city;
    this.roster = roster;
    this.orders = orders;
  }

  print(): void {
    console.log("\n================ LUNCH SERVICE REPORT ================");
    console.log("Orders:");
    for (const o of this.orders.all()) {
      const from = this.city.restaurant(o.restaurantId);
      const courier = o.courierId ? this.roster.get(o.courierId) : undefined;
      const who = courier ? `${courier.name} (${courier.profile.vehicle})` : "-";
      const when = o.deliveredAt === undefined ? "" : this.clock.format(o.deliveredAt);
      const late = o.deliveredAt !== undefined && o.deliveredAt > o.promisedBy ? ` LATE by ${o.deliveredAt - o.promisedBy} min` : "";
      console.log(
        `  ${o.id}  ${from.name.padEnd(16)} ${from.zone.padEnd(10)} -> ${o.dropoffZone.padEnd(10)} ` +
          `${who.padEnd(17)} ${o.status.padEnd(9)} ${when}${late}`,
      );
    }

    const delivered = this.orders.withStatus("DELIVERED");
    const lateCount = delivered.filter((o) => (o.deliveredAt ?? 0) > o.promisedBy).length;
    console.log(`\nDelivered ${delivered.length}/${this.orders.all().length}, late ${lateCount}`);

    console.log("\nCouriers:");
    for (const c of this.roster.all()) {
      console.log(`  ${c.name.padEnd(7)} ${c.profile.vehicle.padEnd(8)} deliveries ${c.deliveries}  ${c.kmTravelled} km  now ${c.status}`);
    }
    console.log("======================================================\n");
  }
}

// ---- Facade -----------------------------------------------------------------

class DeliveryPlatform {
  readonly clock = new Clock();
  readonly ids = new UniqueIdGenerator();
  readonly log: EventLog;
  readonly city = new CityMap();
  readonly roster: CourierRoster;
  readonly orders: OrderBook;
  readonly dispatcher: OrderDispatcher;
  readonly reporter: Reporter;

  constructor() {
    this.log = new EventLog(this.clock);
    this.roster = new CourierRoster(this.log);
    this.orders = new OrderBook(this.clock, this.ids, this.log);
    this.dispatcher = new OrderDispatcher(this.clock, this.city, this.roster, this.orders, this.ids, this.log);
    this.reporter = new Reporter(this.clock, this.city, this.roster, this.orders);
  }

  run(minutes: number, step = 1): void {
    for (let i = 0; i < minutes; i += step) {
      this.clock.advance(step);
      this.dispatcher.tick();
      this.orders.refreshReady();
      this.dispatcher.dispatchReady();
    }
  }
}

// ---- Simulation -------------------------------------------------------------

function runSimulation(): DeliveryPlatform {
  const p = new DeliveryPlatform();

  p.city.addZone({ code: "DOWNTOWN", name: "Downtown", x: 0, y: 0 });
  p.city.addZone({ code: "MIDTOWN", name: "Midtown", x: 2, y: 3 });
  p.city.addZone({ code: "RIVERSIDE", name: "Riverside", x: -3, y: 1 });
  p.city.addZone({ code: "UNIVERSITY", name: "University", x: 4, y: -2 });
  p.city.addZone({ code: "SUBURBS", name: "Northern Suburbs", x: -6, y: 6 });
  p.city.addZone({ code: "AIRPORT", name: "Airport", x: 9, y: -6 });

  p.city.addRestaurant({ id: "R1", name: "Noodle Bar", zone: "DOWNTOWN" });
  p.city.addRestaurant({ id: "R2", name: "Taco Town", zone: "MIDTOWN" });
  p.city.addRestaurant({ id: "R3", name: "Green Bowl", zone: "RIVERSIDE" });
  p.city.addRestaurant({ id: "R4", name: "Burger Lab", zone: "UNIVERSITY" });

  // Onboarding: register, then approve zones after each check-ride.
  p.roster.register("C1", "Priya");
  p.roster.approveZone("C1", "DOWNTOWN");
  p.roster.approveZone("C1", "MIDTOWN");

  p.roster.register("C2", "Marco", { vehicle: "CAR", maxOrders: 3 });
  p.roster.approveZone("C2", "DOWNTOWN");
  p.roster.approveZone("C2", "UNIVERSITY");
  p.roster.approveZone("C2", "AIRPORT");

  p.roster.register("C3", "Jess", { vehicle: "SCOOTER" });
  p.roster.approveZone("C3", "RIVERSIDE");
  p.roster.approveZone("C3", "DOWNTOWN");

  // Tunde transferred from another city with his zones already approved.
  p.roster.register("C4", "Tunde", { vehicle: "CAR", zones: ["SUBURBS", "RIVERSIDE", "MIDTOWN"] });

  p.roster.goOnline("C1", "DOWNTOWN");
  p.roster.goOnline("C2", "UNIVERSITY");
  p.roster.goOnline("C3", "RIVERSIDE");
  p.roster.goOnline("C4", "MIDTOWN");

  p.orders.place("R1", "Ana", "MIDTOWN", 12);
  p.orders.place("R1", "Hotel guest (Rm 412)", "AIRPORT", 14);
  p.run(5);
  p.orders.place("R3", "Ben", "SUBURBS", 10);
  p.orders.place("R4", "Chen", "UNIVERSITY", 8);
  p.run(10);
  p.orders.place("R2", "Dee", "DOWNTOWN", 10);
  p.orders.place("R3", "Eli", "DOWNTOWN", 15);
  p.run(15);
  p.orders.place("R1", "Fatima", "UNIVERSITY", 10);
  p.run(90);

  p.reporter.print();
  return p;
}

runSimulation();
