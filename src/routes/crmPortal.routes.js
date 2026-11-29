import express from "express";
import rateLimit from "express-rate-limit";
import { getPortal, getPortalInvoicePdf, getPortalTicket, createPortalTicket, addPortalComment } from "../controllers/crmPortal.controller.js";

const router = express.Router();

const TOO_MANY = { success: false, message: "Too many requests from this connection. Please wait a few minutes and try again." };
const limiter = (max) => rateLimit({ windowMs: 15 * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: TOO_MANY });
const readLimiter = limiter(120);
const writeLimiter = limiter(15);

router.get("/:token", readLimiter, getPortal);
router.get("/:token/invoices/:id/pdf", readLimiter, getPortalInvoicePdf);
router.get("/:token/tickets/:number", readLimiter, getPortalTicket);
router.post("/:token/tickets", writeLimiter, createPortalTicket);
router.post("/:token/tickets/:number/comments", writeLimiter, addPortalComment);

export default router;
