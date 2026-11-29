import express from "express";
import rateLimit from "express-rate-limit";
import { getDiscoveryForm, submitDiscoveryForm } from "../controllers/crmDiscovery.controller.js";

const router = express.Router();

const TOO_MANY = { success: false, message: "Too many requests from this connection. Please wait a few minutes and try again." };
const readLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: TOO_MANY });
const submitLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: TOO_MANY });

router.get("/:token", readLimiter, getDiscoveryForm);
router.post("/:token", submitLimiter, submitDiscoveryForm);

export default router;
