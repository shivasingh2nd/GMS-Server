import mongoose from "mongoose";
import Consumer from "../models/Consumer.js";
import Dac from "../models/Dac.js";
import Distributor from "../models/Distributor.js";
import { startOfUtcDay } from "../utils/dateUtils.js";
import { ownedFilter } from "../utils/ownedFilter.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
// Export mode returns every matching row in one query; capped to protect the server.
const EXPORT_CAP = 20000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isTrue(value) {
  return value === "true" || value === "1";
}

function resolveToday(raw) {
  const value = String(raw || "").trim();
  if (!value) return startOfUtcDay(new Date());
  if (!ISO_DATE.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Consumers whose last DAC's interval has run out and who have not booked since.
 *
 * Everything happens in a single aggregation, so one request is one DB round
 * trip and only one page of rows ever leaves the database:
 *   1. Dac side: reduce to each consumer's latest DAC (the {owner, consumer,
 *      dacDate} index serves the sort), keep those where dacDate + intervalDays
 *      <= today. Only this small set is joined with consumers.
 *   2. Optional (includeNever): union in consumers that have no DAC at all.
 *      Skipped by default, because it scans the whole consumer master.
 *   3. $facet returns the page (or, with all=true for exports, every row up to
 *      a cap) and the total together; distributor names are
 *      joined for the page rows only.
 */
export const listDueConsumers = async (req, res) => {
  try {
    const today = resolveToday(req.query.today);
    if (!today) {
      return res.status(400).json({ message: "today must be YYYY-MM-DD" });
    }

    let distributorId = null;
    if (req.query.distributor) {
      if (!mongoose.isValidObjectId(req.query.distributor)) {
        return res.status(400).json({ message: "Invalid distributor" });
      }
      distributorId = new mongoose.Types.ObjectId(String(req.query.distributor));
    }

    const includeNever = isTrue(req.query.includeNeverBooked);
    const exportAll = isTrue(req.query.all);
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const requestedLimit =
      Number.parseInt(String(req.query.limit || String(DEFAULT_LIMIT)), 10) || DEFAULT_LIMIT;
    const limit = Math.min(Math.max(requestedLimit, 1), MAX_LIMIT);

    const consumerMatch = ownedFilter(req, distributorId ? { distributor: distributorId } : {});
    const consumerFields = {
      consumerNumber: 1,
      name: 1,
      phone: 1,
      distributor: 1,
      isBlocked: 1,
      blockRemarks: 1,
    };

    const pipeline = [
      { $match: ownedFilter(req) },
      { $sort: { consumer: 1, dacDate: -1 } },
      {
        $group: {
          _id: "$consumer",
          lastDacDate: { $first: "$dacDate" },
          intervalDays: { $first: "$intervalDays" },
        },
      },
      {
        $addFields: {
          dueDate: {
            $add: ["$lastDacDate", { $multiply: ["$intervalDays", DAY_MS] }],
          },
        },
      },
      { $match: { dueDate: { $lte: today } } },
      {
        $lookup: {
          from: Consumer.collection.name,
          localField: "_id",
          foreignField: "_id",
          pipeline: [{ $match: consumerMatch }, { $project: consumerFields }],
          as: "consumer",
        },
      },
      { $unwind: "$consumer" },
      {
        $project: {
          _id: "$consumer._id",
          consumerNumber: "$consumer.consumerNumber",
          name: "$consumer.name",
          phone: "$consumer.phone",
          distributor: "$consumer.distributor",
          isBlocked: "$consumer.isBlocked",
          blockRemarks: "$consumer.blockRemarks",
          lastDacDate: 1,
          dueDate: 1,
          neverBooked: { $literal: false },
        },
      },
    ];

    if (includeNever) {
      pipeline.push({
        $unionWith: {
          coll: Consumer.collection.name,
          pipeline: [
            { $match: consumerMatch },
            {
              $lookup: {
                from: Dac.collection.name,
                localField: "_id",
                foreignField: "consumer",
                pipeline: [
                  { $match: { isDeleted: { $ne: true } } },
                  { $limit: 1 },
                  { $project: { _id: 1 } },
                ],
                as: "dacs",
              },
            },
            { $match: { dacs: { $size: 0 } } },
            {
              $project: {
                ...consumerFields,
                lastDacDate: { $literal: null },
                dueDate: { $literal: null },
                neverBooked: { $literal: true },
              },
            },
          ],
        },
      });
    }

    pipeline.push({
      $facet: {
        items: [
          // Longest-waiting first; never-booked consumers (when shown) last.
          { $sort: { neverBooked: 1, dueDate: 1, consumerNumber: 1 } },
          ...(exportAll
            ? [{ $limit: EXPORT_CAP }]
            : [{ $skip: (page - 1) * limit }, { $limit: limit }]),
          {
            $lookup: {
              from: Distributor.collection.name,
              localField: "distributor",
              foreignField: "_id",
              pipeline: [{ $project: { name: 1, company: 1 } }],
              as: "distributor",
            },
          },
          { $unwind: { path: "$distributor", preserveNullAndEmptyArrays: true } },
          { $project: { dueDate: 0 } },
        ],
        total: [{ $count: "n" }],
      },
    });

    const [result] = await Dac.aggregate(pipeline);
    const items = result?.items ?? [];
    res.json({
      items,
      total: result?.total?.[0]?.n ?? 0,
      page: exportAll ? 1 : page,
      limit: exportAll ? items.length : limit,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
