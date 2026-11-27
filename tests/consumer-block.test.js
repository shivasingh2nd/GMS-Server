import { describe, expect, it } from "vitest";
import Consumer from "../models/Consumer.js";
import Dac from "../models/Dac.js";
import Distributor from "../models/Distributor.js";
import User from "../models/User.js";
import { createDac, updateDac } from "../controllers/dacController.js";
import { blockConsumer, unblockConsumer } from "../controllers/consumerBlockController.js";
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

async function setup() {
  const owner = await User.create({
    name: "Owner",
    email: `owner-${Date.now()}-${Math.random().toString(16).slice(2)}@test.local`,
    password: "password123",
    role: "user",
  });
  const distributor = await Distributor.create({
    owner: owner._id,
    name: "Supply Co",
    company: "IOCL",
    address: "Depot",
  });
  const consumer = await Consumer.create({
    owner: owner._id,
    distributor: distributor._id,
    consumerNumber: "C1",
    name: "NAME ONE",
    phone: "9999999999",
  });
  return { owner, distributor, consumer };
}

const reqFor = (owner, extra) => ({ user: { _id: owner._id }, query: {}, body: {}, params: {}, ...extra });

const dacBody = (distributor, extra = {}) => ({
  distributorId: String(distributor._id),
  consumerNumber: "C1",
  dacNumber: "D1",
  dacDate: "2026-03-01",
  amount: 900,
  paymentMethod: "Cash",
  deliveryDone: true,
  intervalDays: 25,
  ...extra,
});

describe("consumer block", () => {
  it("requires remarks, then blocks and unblocks", async () => {
    const { owner, consumer } = await setup();

    const noRemarks = mockRes();
    await blockConsumer(reqFor(owner, { params: { id: String(consumer._id) }, body: { remarks: "  " } }), noRemarks);
    expect(noRemarks.statusCode).toBe(400);

    const blocked = mockRes();
    await blockConsumer(
      reqFor(owner, { params: { id: String(consumer._id) }, body: { remarks: " Cheque bounced " } }),
      blocked
    );
    expect(blocked.body.isBlocked).toBe(true);
    expect(blocked.body.blockRemarks).toBe("Cheque bounced");
    expect(blocked.body.distributor.name).toBe("Supply Co");

    const unblocked = mockRes();
    await unblockConsumer(reqFor(owner, { params: { id: String(consumer._id) } }), unblocked);
    expect(unblocked.body.isBlocked).toBe(false);
    expect(unblocked.body.blockRemarks).toBeUndefined();
  });

  it("will not touch another owner's consumer", async () => {
    const { consumer } = await setup();
    const stranger = await User.create({
      name: "Stranger",
      email: `s-${Date.now()}@test.local`,
      password: "password123",
      role: "user",
    });
    const res = mockRes();
    await blockConsumer(
      reqFor(stranger, { params: { id: String(consumer._id) }, body: { remarks: "x" } }),
      res
    );
    expect(res.statusCode).toBe(404);
  });

  it("rejects new DACs while blocked and accepts them after unblocking", async () => {
    const { owner, distributor, consumer } = await setup();
    await blockConsumer(
      reqFor(owner, { params: { id: String(consumer._id) }, body: { remarks: "Hold" } }),
      mockRes()
    );

    const rejected = mockRes();
    await createDac(reqFor(owner, { body: dacBody(distributor) }), rejected);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.body.consumerBlocked).toBe(true);
    expect(rejected.body.blockRemarks).toBe("Hold");
    expect(await Dac.countDocuments({ consumer: consumer._id })).toBe(0);

    await unblockConsumer(reqFor(owner, { params: { id: String(consumer._id) } }), mockRes());
    const accepted = mockRes();
    await createDac(reqFor(owner, { body: dacBody(distributor) }), accepted);
    expect(accepted.statusCode).toBe(201);
  });

  it("will not move a DAC onto a blocked consumer", async () => {
    const { owner, distributor, consumer } = await setup();
    const other = await Consumer.create({
      owner: owner._id,
      distributor: distributor._id,
      consumerNumber: "C2",
      name: "NAME TWO",
    });
    const created = mockRes();
    await createDac(reqFor(owner, { body: dacBody(distributor) }), created);
    await blockConsumer(
      reqFor(owner, { params: { id: String(other._id) }, body: { remarks: "Hold" } }),
      mockRes()
    );

    const res = mockRes();
    await updateDac(
      reqFor(owner, {
        params: { id: String(created.body.dac._id) },
        body: { consumerId: String(other._id) },
      }),
      res
    );
    expect(res.statusCode).toBe(409);
    expect(res.body.consumerBlocked).toBe(true);
    expect(consumer).toBeTruthy();
  });

  it("exposes block state on the due list", async () => {
    const { owner, distributor, consumer } = await setup();
    await createDac(reqFor(owner, { body: dacBody(distributor) }), mockRes());
    await blockConsumer(
      reqFor(owner, { params: { id: String(consumer._id) }, body: { remarks: "Hold" } }),
      mockRes()
    );

    const res = mockRes();
    await listDueConsumers(reqFor(owner, { query: { today: "2026-06-01" } }), res);
    expect(res.body.items[0].isBlocked).toBe(true);
    expect(res.body.items[0].blockRemarks).toBe("Hold");
  });
});
