import { describe, expect, it } from "vitest";
import Consumer from "../models/Consumer.js";
import Dac from "../models/Dac.js";
import Distributor from "../models/Distributor.js";
import User from "../models/User.js";
import { listDueConsumers } from "../controllers/dueConsumerController.js";

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

async function createOwner() {
  return User.create({
    name: "Owner",
    email: `owner-${Date.now()}-${Math.random().toString(16).slice(2)}@test.local`,
    password: "password123",
    role: "user",
  });
}

async function setup() {
  const owner = await createOwner();
  const distributor = await Distributor.create({
    owner: owner._id,
    name: "Supply Co",
    company: "IOCL",
    address: "Depot",
  });
  return { owner, distributor };
}

const makeConsumer = (owner, distributor, consumerNumber, extra = {}) =>
  Consumer.create({
    owner: owner._id,
    distributor: distributor._id,
    consumerNumber,
    name: `NAME ${consumerNumber}`,
    phone: "9999999999",
    ...extra,
  });

const makeDac = (owner, distributor, consumer, dacNumber, dacDate, extra = {}) =>
  Dac.create({
    owner: owner._id,
    consumer: consumer._id,
    dacNumber,
    dacDate: new Date(dacDate),
    amount: 900,
    paymentMethod: "CASH",
    deliveryDone: true,
    bookingInDistributor: distributor._id,
    intervalDays: 25,
    ...extra,
  });

async function call(owner, query) {
  const res = mockRes();
  await listDueConsumers({ user: { _id: owner._id }, query }, res);
  return res;
}

describe("due consumers", () => {
  it("lists consumers whose latest DAC interval has elapsed", async () => {
    const { owner, distributor } = await setup();
    const due = await makeConsumer(owner, distributor, "DUE");
    const edge = await makeConsumer(owner, distributor, "EDGE");
    const notYet = await makeConsumer(owner, distributor, "NOTYET");

    await makeDac(owner, distributor, due, "D1", "2026-01-01T00:00:00Z");
    // 2026-01-01 + 25 days = 2026-01-26, due on that exact day
    await makeDac(owner, distributor, edge, "D2", "2026-01-01T00:00:00Z");
    await makeDac(owner, distributor, notYet, "D3", "2026-01-10T00:00:00Z");

    const res = await call(owner, { today: "2026-01-26" });
    const numbers = res.body.items.map((r) => r.consumerNumber);
    expect(numbers).toEqual(["DUE", "EDGE"]);
    expect(res.body.total).toBe(2);
    expect(res.body.items[0].distributor.name).toBe("Supply Co");
    expect(res.body.items[0].phone).toBe("9999999999");

    const dayBefore = await call(owner, { today: "2026-01-25" });
    expect(dayBefore.body.total).toBe(0);
  });

  it("drops a consumer once a newer DAC resets the interval", async () => {
    const { owner, distributor } = await setup();
    const consumer = await makeConsumer(owner, distributor, "REBOOKED");
    await makeDac(owner, distributor, consumer, "D1", "2026-01-01T00:00:00Z");
    await makeDac(owner, distributor, consumer, "D2", "2026-02-01T00:00:00Z");

    const res = await call(owner, { today: "2026-02-10" });
    expect(res.body.total).toBe(0);
  });

  it("uses each DAC's own interval and ignores deleted DACs", async () => {
    const { owner, distributor } = await setup();
    const long = await makeConsumer(owner, distributor, "LONG");
    const ghost = await makeConsumer(owner, distributor, "GHOST");
    await makeDac(owner, distributor, long, "D1", "2026-01-01T00:00:00Z", {
      intervalDays: 40,
    });
    await makeDac(owner, distributor, ghost, "D2", "2026-01-01T00:00:00Z");
    // A newer but deleted DAC must not reset the interval.
    await makeDac(owner, distributor, ghost, "D3", "2026-02-01T00:00:00Z", {
      isDeleted: true,
    });

    const res = await call(owner, { today: "2026-02-05" });
    expect(res.body.items.map((r) => r.consumerNumber)).toEqual(["GHOST"]);
  });

  it("hides never-booked consumers by default and shows them on request, last", async () => {
    const { owner, distributor } = await setup();
    const due = await makeConsumer(owner, distributor, "DUE");
    await makeConsumer(owner, distributor, "NEVER");
    await makeDac(owner, distributor, due, "D1", "2026-01-01T00:00:00Z");

    const hidden = await call(owner, { today: "2026-03-01" });
    expect(hidden.body.items.map((r) => r.consumerNumber)).toEqual(["DUE"]);

    const shown = await call(owner, { today: "2026-03-01", includeNeverBooked: "true" });
    expect(shown.body.items.map((r) => r.consumerNumber)).toEqual(["DUE", "NEVER"]);
    expect(shown.body.items[1].neverBooked).toBe(true);
    expect(shown.body.items[1].lastDacDate).toBeNull();
  });

  it("filters by distributor, paginates, and stays scoped to the owner", async () => {
    const { owner, distributor } = await setup();
    const other = await Distributor.create({
      owner: owner._id,
      name: "Other Co",
      company: "BPCL",
      address: "Depot 2",
    });
    const a = await makeConsumer(owner, distributor, "A1");
    const b = await makeConsumer(owner, distributor, "A2");
    const c = await makeConsumer(owner, other, "B1");
    for (const [i, consumer] of [a, b, c].entries()) {
      await makeDac(owner, distributor, consumer, `D${i}`, "2026-01-01T00:00:00Z");
    }

    const stranger = await createOwner();
    const sd = await Distributor.create({
      owner: stranger._id,
      name: "X",
      company: "HPCL",
      address: "Y",
    });
    const sc = await makeConsumer(stranger, sd, "S1");
    await makeDac(stranger, sd, sc, "DS", "2026-01-01T00:00:00Z");

    const all = await call(owner, { today: "2026-03-01" });
    expect(all.body.total).toBe(3);

    const filtered = await call(owner, {
      today: "2026-03-01",
      distributor: String(other._id),
    });
    expect(filtered.body.items.map((r) => r.consumerNumber)).toEqual(["B1"]);

    const pageTwo = await call(owner, { today: "2026-03-01", page: "2", limit: "2" });
    expect(pageTwo.body.items).toHaveLength(1);
    expect(pageTwo.body.total).toBe(3);
  });

  it("rejects malformed input", async () => {
    const { owner } = await setup();
    expect((await call(owner, { today: "yesterday" })).statusCode).toBe(400);
    expect((await call(owner, { distributor: "nope" })).statusCode).toBe(400);
  });
});

describe("due consumers: 605010 scenario", () => {
  it("only the latest DAC counts, and a new DAC removes the consumer", async () => {
    const { owner, distributor } = await setup();
    const consumer = await makeConsumer(owner, distributor, "605010");
    await makeDac(owner, distributor, consumer, "D1", "2026-06-10T00:00:00Z", { intervalDays: 25 });
    await makeDac(owner, distributor, consumer, "D2", "2026-07-12T00:00:00Z", { intervalDays: 25 });
    await makeDac(owner, distributor, consumer, "D3", "2026-07-15T00:00:00Z", { intervalDays: 30 });

    // 15/07 + 30 days = 14/08/2026
    expect((await call(owner, { today: "2026-08-13" })).body.total).toBe(0);
    const onDay = await call(owner, { today: "2026-08-14" });
    expect(onDay.body.items.map((r) => r.consumerNumber)).toEqual(["605010"]);
    expect(onDay.body.items[0].lastDacDate.toISOString()).toBe("2026-07-15T00:00:00.000Z");

    const dec = await call(owner, { today: "2026-12-07" });
    expect(dec.body.total).toBe(1);
    expect(dec.body.items[0].lastDacDate.toISOString()).toBe("2026-07-15T00:00:00.000Z");

    await makeDac(owner, distributor, consumer, "D4", "2026-12-07T00:00:00Z", { intervalDays: 25 });
    expect((await call(owner, { today: "2026-12-07" })).body.total).toBe(0);
    // ... and returns once the new interval has passed (07/12 + 25 = 01/01/2027)
    expect((await call(owner, { today: "2027-01-01" })).body.total).toBe(1);
  });
});

describe("due consumers: export mode", () => {
  it("all=true returns every row instead of one page", async () => {
    const { owner, distributor } = await setup();
    for (let i = 1; i <= 5; i += 1) {
      const consumer = await makeConsumer(owner, distributor, `C${i}`);
      await makeDac(owner, distributor, consumer, `D${i}`, "2026-01-01T00:00:00Z");
    }
    const paged = await call(owner, { today: "2026-06-01", limit: "2" });
    expect(paged.body.items).toHaveLength(2);
    expect(paged.body.total).toBe(5);

    const all = await call(owner, { today: "2026-06-01", limit: "2", all: "true" });
    expect(all.body.items).toHaveLength(5);
    expect(all.body.total).toBe(5);
  });
});
