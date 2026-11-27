import Consumer from "../models/Consumer.js";
import { ownedFilter } from "../utils/ownedFilter.js";

const MAX_REMARKS = 500;

const populateDistributor = { path: "distributor", select: "name company" };

/** PUT /consumers/:id/block  { remarks } */
export const blockConsumer = async (req, res) => {
  try {
    const remarks = String(req.body?.remarks ?? "").trim();
    if (!remarks) {
      return res.status(400).json({ message: "Remarks are required to block a consumer" });
    }
    if (remarks.length > MAX_REMARKS) {
      return res
        .status(400)
        .json({ message: `Remarks can be at most ${MAX_REMARKS} characters` });
    }

    const consumer = await Consumer.findOneAndUpdate(
      ownedFilter(req, { _id: req.params.id }),
      { isBlocked: true, blockRemarks: remarks, blockedAt: new Date() },
      { new: true }
    ).populate(populateDistributor);

    if (!consumer) {
      return res.status(404).json({ message: "Consumer not found" });
    }
    res.json(consumer);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/** PUT /consumers/:id/unblock */
export const unblockConsumer = async (req, res) => {
  try {
    const consumer = await Consumer.findOneAndUpdate(
      ownedFilter(req, { _id: req.params.id }),
      { isBlocked: false, $unset: { blockRemarks: 1 }, blockedAt: null },
      { new: true }
    ).populate(populateDistributor);

    if (!consumer) {
      return res.status(404).json({ message: "Consumer not found" });
    }
    res.json(consumer);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
