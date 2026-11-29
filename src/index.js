// index.js

import dotenv from "dotenv";

// --- LOAD ENV BEFORE OTHER IMPORTS ---
dotenv.config();

import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import mongoose from "mongoose";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import crypto from "crypto";
import passport from "passport";
import Stripe from "stripe";
import Razorpay from "razorpay";
import { sendEmail, fromAddresses } from "./config/emailService.js";
import { generateEnrollmentDetailsForSales, generatePaymentSuccessEmail, generateAbandonedCartEmail, generateDay3Email, generateDay7Email } from "./utils/emailTemplate.js";
import { encryptToken, tryEncryptToken } from "./utils/tokenCrypto.js";
import { enrolPaidOrder, healUnenrolledPaidOrder } from "./services/orderEnrolment.js";
import { createLogger } from "./utils/logger.js";
const logger = createLogger("index");

// ─── Startup Config Validation ──────────────────────────────────────────────
// Fail fast on missing required secrets instead of surfacing confusing errors
// from deep inside a dependency (e.g. Stripe's "Neither apiKey nor
// config.authenticator provided", jwt.sign(undefined), or a raw Mongo timeout).
// Must run before Stripe/Razorpay are constructed below, since those throw
// synchronously on a missing key.
const REQUIRED_ENV_VARS = ['MONGO_DB', 'JWT_SECRET', 'ADMIN_JWT_SECRET', 'CRM_JWT_SECRET', 'STRIPE_SECRET'];
const missingEnvVars = REQUIRED_ENV_VARS.filter((key) => !process.env[key]);
if (missingEnvVars.length > 0) {
  logger.error(`Missing required environment variable(s): ${missingEnvVars.join(', ')}`);
  process.exit(1);
}

const stripe = new Stripe(process.env.STRIPE_SECRET);
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// --- CONFIGURATION ---
import "./config/passport.js";

import connectDb from "./config/db.js";
import { User } from "./models/user.model.js";
import enquiryRoutes from "./routes/enquiry.routes.js";
import enrollmentRoutes from "./routes/enrollment.route.js";
import subscriptionRoutes from "./routes/subscription.routes.js";
import authRoutes from "./routes/auth.routes.js";
import blogRoutes from "./routes/blog.routes.js";
import chatRoutes from "./routes/chat.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import courseRoutes from "./routes/course.routes.js";
import referralRoutes from "./routes/referral.routes.js";
import abandonedEnrollmentRoutes from "./routes/abandoned-enrollment.routes.js";
import courseViewRoutes from "./routes/courseView.routes.js";
import testimonialRoutes from "./routes/testimonial.routes.js";
import questionCommentRoutes from "./routes/questionComment.routes.js";
import assessmentResultRoutes from "./routes/assessmentResult.routes.js";
import aiToolReportRoutes from "./routes/aiToolReport.routes.js";
import seoGeoRoutes from "./routes/seo-geo.routes.js";
import seoOpsRoutes from "./routes/seoOps.routes.js";
import seoIntelRoutes from "./routes/seoIntel.routes.js";
import contentFactoryRoutes from "./routes/contentFactory.routes.js";
import contentFactoryExternalRoutes from "./routes/contentFactoryExternal.routes.js";
import courseFactoryRoutes from "./routes/courseFactory.routes.js";
import adCreativeFactoryRoutes from "./routes/adCreativeFactory.routes.js";
import socialFactoryRoutes from "./routes/socialFactory.routes.js";
import globalSearchRoutes from "./routes/globalSearch.routes.js";
import marketingCalendarRoutes from "./routes/marketingCalendar.routes.js";
import newsRadarRoutes from "./routes/newsRadar.routes.js";
import academyRoutes from "./routes/academy.routes.js";
import seoTopicClusterRoutes from "./routes/seoTopicCluster.routes.js";
import internalLinkRecommendationRoutes from "./routes/internalLinkRecommendation.routes.js";
import authorRoutes from "./routes/author.routes.js";
import leadCaptureRoutes from "./routes/leadCapture.routes.js";
import instructorRoutes from "./routes/instructor.routes.js";
import instructorTeachingRoutes from "./routes/instructorTeaching.routes.js";
import adminTrainingRoutes from "./routes/adminTraining.routes.js";
import skillsGapRoutes from "./routes/skillsGap.routes.js";
import crmRoutes from "./routes/crm.routes.js";
import crmAuthRoutes from "./routes/crmAuth.routes.js";
import crmDiscoveryRoutes from "./routes/crmDiscovery.routes.js";
import crmPortalRoutes from "./routes/crmPortal.routes.js";
import { createRenewalTasks } from "./services/crmRenewals.js";
import { runSlaAlerts } from "./services/crmSupportNotify.js";
import { handleZohoCallback } from "./controllers/crmZoho.controller.js";
import { handleLinkedinCallback } from "./controllers/crmLinkedin.controller.js";
import metaWebhookRoutes from "./routes/metaWebhook.routes.js";
import whatsappWebhookRoutes from "./routes/whatsappWebhook.routes.js";
import igCommentTriggerRoutes from "./routes/igCommentTrigger.routes.js";
import { getAdPerformanceHandler } from "./controllers/adPerformance.controller.js";
import { sendMetaPurchase } from "./services/metaConversions.js";
import { ensureDefaultPipelines, ensureCorporateStages, ensureConsultingPipeline } from "./controllers/crmPipeline.controller.js";
import { ensureDefaultServices } from "./controllers/crmService.controller.js";
import { backfillPhoneNormalized } from "./services/crmLeadIntake.js";
import { syncCrmOnOrderPaidSafely } from "./services/crmOrderSync.js";
import { authenticateCrm } from "./middleware/authenticateCrm.js";
import careerRoutes from "./routes/career.routes.js";
import Coupon from "./models/coupon.model.js";
import { validateCoupon, incrementCouponUsage } from "./controllers/coupon.controller.js";
import { handleResendWebhook } from "./services/resendWebhook.js";
import { registerCampaignEventListeners, emitCampaignEvent, CAMPAIGN_EVENTS } from "./services/campaignEventTrigger.js";
import { generateRecoveryEmail } from "./services/recoveryEmailAgent.js";
import { runAtRiskScan } from "./services/atRiskLearnerAgent.js";
import Enquiry from "./models/enquiry.model.js";
import { authenticateAdmin, requirePage } from "./middleware/authenticateAdmin.js";
import { authenticateJWT } from "./middleware/authenticateJWT.js";
import { Order } from "./models/order.model.js";
import { computeQuote, refreshPriceCatalog, instalmentEligible, splitInstalments } from './utils/pricing.js';
import { handleRazorpayWebhook, initialDueAt } from './services/instalments.js';

const app = express();
app.set('trust proxy', 1); // trust first proxy (Render/Railway/Vercel reverse proxy)

// Health check endpoint — registered before CORS middleware so Railway's
// server-to-server healthcheck requests (which have no Origin header) are not blocked.
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

const allowedOrigins = process.env.WHITELISTED_URLS
  ? process.env.WHITELISTED_URLS.split(',').map(url => url.trim())
  : [];

// Routes hit by the Hana Agent (Python service) via server-to-server POSTs,
// which never carry a browser Origin header — exempt them from the
// Origin-required-in-production check below (same reasoning as /health).
// The Google OAuth routes are hit via top-level browser navigation/redirect
// (not fetch/XHR), so they never carry an Origin header either.
// The Stripe, Resend and Meta Lead Ads webhooks are server-to-server deliveries from those
// providers — they never carry a browser Origin header, and rejecting them
// here would block the request before it ever reaches signature verification.
// The Content Factory external-trend endpoint is hit by an unattended cloud
// routine (server-to-server, service-key auth) — same reasoning.
const noOriginRequiredPaths = [
  '/enquiry',
  '/skills-gap/email-plan',
  '/api/auth/google',
  '/api/auth/google/callback',
  '/admin/seo-intel/oauth/callback',
  '/api/crm/zoho/callback',
  '/api/crm/linkedin/callback',
  '/stripe/webhook',
  '/webhooks/resend',
  '/webhooks/meta-leads',
  '/webhooks/whatsapp',
  '/razorpay/webhook',
  '/admin/content-factory-external/import/external-trend',
  '/api/coupons/public', // Hana Agent's server-to-server coupon lookup (public, read-only)
];

// GET /blog/:slug is the server-rendered OG-tag HTML crawled by social-media
// link-preview bots (WhatsApp, Facebook, Twitter, LinkedIn, Slack) — those
// crawlers never send a browser Origin header, so it needs prefix matching
// rather than the exact-path check used above.
const noOriginRequiredPrefixes = ['/blog/'];

const corsOptionsDelegate = function (req, callback) {
  // Unsubscribe links are opened from mail clients (no Origin), one-click
  // POSTs come from mailbox providers' servers, and the confirm form posts from
  // the backend-rendered page itself. None of these need CORS headers, and the
  // HMAC token in the query string is the only gate.
  if (req.path === '/unsubscribe') {
    return callback(null, { origin: false });
  }
  const exemptFromOriginRequirement = !req.headers.origin && (
    noOriginRequiredPaths.includes(req.path) ||
    noOriginRequiredPrefixes.some((prefix) => req.path.startsWith(prefix))
  );
  callback(null, {
    origin: function (origin, cb) {
      if (!origin) {
        if (exemptFromOriginRequirement) {
          return cb(null, true);
        }
        if (process.env.NODE_ENV === 'production') {
          logger.warn(`[cors] rejected — no Origin header: ${req.method} ${req.path}`);
          const err = new Error("Origin required in production");
          err.status = 403;
          return cb(err);
        }
        return cb(null, true);
      }
      if (allowedOrigins.length > 0 && allowedOrigins.includes(origin)) {
        return cb(null, true);
      } else if (allowedOrigins.length === 0 && process.env.NODE_ENV !== 'production') {
        return cb(null, true);
      } else {
        logger.warn(`[cors] rejected — origin not allowed: ${req.method} ${req.path} origin=${origin}`);
        const err = new Error("Not allowed by CORS");
        err.status = 403;
        return cb(err);
      }
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-timestamp",
      "x-checksum",
      "x-service-key",
      "Access-Control-Allow-Origin",
    ],
    credentials: true,
  });
};
app.use(cors(corsOptionsDelegate));
// /webhooks/resend needs its raw, unparsed body to verify the svix signature
// (see src/services/resendWebhook.js) — express.json() here would consume
// the request stream first and hand the route only a parsed object.
// /api/crm/leads/import parses its own (larger) JSON body on the route, and the
// Meta webhook needs the raw bytes to check its signature.
// Security headers. CORP is cross-origin so the sites can still embed media served from this API.
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
const RAW_BODY_PATHS = new Set(['/webhooks/resend', '/webhooks/meta-leads', '/webhooks/whatsapp', '/razorpay/webhook', '/api/crm/leads/import']);
app.use((req, res, next) => {
  if (RAW_BODY_PATHS.has(req.path)) {
    return next();
  }
  return express.json()(req, res, next);
});
// --- Persistent order store via MongoDB (24-hour TTL) ---

const PendingOrderSchema = new mongoose.Schema({
  orderId: { type: String, required: true, unique: true, index: true },
  provider: { type: String, enum: ['stripe', 'razorpay'] },
  razorpayOrderId: { type: String },
  courseId: { type: String },
  enrollmentType: { type: String },
  participants: { type: Number },
  currency: { type: String },
  basePriceMinor: { type: Number },
  unitAmountMinor: { type: Number },
  quantity: { type: Number },
  expectedTotalMinor: { type: Number },
  // Interest-free two-instalment plan: expectedTotalMinor stays the full price, firstInstalmentMinor is
  // what this checkout collects and secondInstalmentMinor is the balance paid later.
  paymentPlan: { type: String, enum: ['full', 'two_instalment'], default: 'full' },
  firstInstalmentMinor: { type: Number },
  secondInstalmentMinor: { type: Number },
  enrollmentDiscountPercent: { type: Number },
  couponApplied: { type: Boolean },
  couponCode: { type: String },
  couponDiscountPercent: { type: Number },
  referralCode: { type: String },
  referralDiscountPercent: { type: Number },
  totalDiscountPercent: { type: Number },
  status: { type: String, default: 'pending' },
  paidAt: { type: Number },
  razorpayPaymentId: { type: String },
  cartOrderIds: { type: [String], default: undefined }, // for multi-item cart (Razorpay)
  learner: { type: Object },
  courseInfo: { type: Object },
  utm: { type: Object },
  createdAt: { type: Date, default: Date.now, expires: 86400 },
});
const PendingOrder = mongoose.model('PendingOrder', PendingOrderSchema);

// Same shape as before (8 base-36 chars; invoice numbers use the last 6), but from a CSPRNG.
const generateOrderId = () => `ord_${crypto.randomBytes(8).readBigUInt64BE().toString(36).padStart(8, "0").slice(-8)}`;

// --- Pricing utilities ---


// Initialize Passport, but DO NOT use passport.session() for a stateless JWT approach
app.use(passport.initialize());

// Connect to the database
connectDb().then(() => {
  refreshPriceCatalog().catch((err) => console.error("Price catalog refresh failed:", err));
  ensureDefaultPipelines()
    .then(() => ensureCorporateStages())
    .then(() => ensureConsultingPipeline())
    .then(() => ensureDefaultServices())
    .catch((err) => console.error("CRM default pipeline seed failed:", err));
  backfillPhoneNormalized().catch((err) => console.error("CRM phone backfill failed:", err));
});


app.get('/api/ping', (req, res) => {
  // Get the current timestamp
  const timestamp = new Date().toISOString();

  console.log(`Ping received at: ${timestamp}`);

  // Respond with a JSON object confirming the server is awake.
  // This provides a clear, machine-readable confirmation.
  res.status(200).json({
    status: 'awake',
    message: 'Server is active and running.',
    timestamp: timestamp
  });
});

const couponLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false });

// Public, unauthenticated checkout endpoints (guest checkout must stay public) —
// IP-keyed rate limit to blunt abuse of Stripe/Razorpay order creation and
// pricing-quote calls without blocking legitimate multi-item/retry checkout flows.
const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
});

// Use the new database-backed coupon validation from controller
app.post('/api/coupons/validate', couponLimiter, validateCoupon);

// Public: return the best active coupon for a given currency (falls back to global)
// GET /api/coupons/public?currency=inr
app.get('/api/coupons/public', async (req, res) => {
  try {
    const currency = req.query.currency?.toLowerCase() || null;
    const now = new Date();

    const baseFilter = {
      isActive: true,
      $and: [
        { $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }] },
        { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
      ],
    };

    // Try regional coupon first (matches the user's currency), then fall back to global
    const pick = async (currencyFilter) => {
      const candidates = await Coupon.find({ ...baseFilter, ...currencyFilter })
        .sort({ discountPercent: -1 }).limit(10).lean();
      return candidates.find(c => c.maxUsageCount == null || c.currentUsageCount < c.maxUsageCount) || null;
    };

    let coupon = null;
    if (currency) {
      coupon = await pick({ validCurrencies: { $in: [currency] } });
    }
    if (!coupon) {
      coupon = await pick({ $or: [{ validCurrencies: null }, { validCurrencies: { $size: 0 } }] });
    }

    // Fallback: find any active coupon with announcementBannerUrl set
    let announcementBannerUrl = coupon?.announcementBannerUrl || null;
    if (!announcementBannerUrl) {
      const bannerCoupon = await Coupon.findOne({
        isActive: true,
        $and: [
          { $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }] },
          { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
        ],
        announcementBannerUrl: { $exists: true, $ne: null, $ne: "" },
      }).sort({ discountPercent: -1 }).lean();
      announcementBannerUrl = bannerCoupon?.announcementBannerUrl || null;
    }

    if (!coupon) return res.json({ coupon: null });
    return res.json({
      coupon: {
        code: coupon.code,
        discountPercent: coupon.discountPercent,
        description: coupon.description || "",
        expiryDate: coupon.expiryDate,
        isActive: coupon.isActive,
        currentUsageCount: coupon.currentUsageCount,
        maxUsageCount: coupon.maxUsageCount,
        createdAt: coupon.createdAt,
        bannerImageUrl: coupon.bannerImageUrl || null,
        announcementBannerUrl: announcementBannerUrl,
        startDate: coupon.startDate || null,
      },
    });
  } catch (err) {
    console.error("Public coupon fetch error:", err);
    return res.status(500).json({ coupon: null });
  }
});

app.post('/pricing/quote', checkoutLimiter, async (req, res) => {
  try {
    const { courseId, enrollmentType, participants, couponCode, currency, baseMajor, referralCode } = req.body || {};
    if (!courseId || !enrollmentType) {
      return res.status(400).json({ error: 'Missing required fields: courseId, enrollmentType' });
    }

    let referralDiscountRate = 0;
    if (referralCode && typeof referralCode === 'string') {
      const trimmed = referralCode.trim().toUpperCase();
      const referrer = await User.findOne({ referralCode: trimmed }).lean();
      if (referrer) {
        referralDiscountRate = (referrer.referralDiscountPct || 10) / 100;
      }
    }

    const quote = await computeQuote({ courseId, enrollmentType, participants, currency, couponCode, baseMajor, referralDiscountRate });
    return res.json(quote);
  } catch (err) {
    console.error('Quote error:', err.message);
    return res.status(400).json({ error: err.message || 'Failed to compute quote' });
  }
});

app.post('/stripe/checkout', checkoutLimiter, async (req, res) => {
  try {
    const { courseId, enrollmentType, participants, couponCode, currency, baseMajor, clientCalculatedTotal, clientCalculatedCouponDiscount, learner, courseInfo, referralCode, utm } = req.body || {};

    if (!courseId || !enrollmentType) {
      return res.status(400).json({ error: 'Missing required fields: courseId, enrollmentType' });
    }

    let referralDiscountRate = 0;
    if (referralCode && typeof referralCode === 'string') {
      const trimmed = referralCode.trim().toUpperCase();
      const referrer = await User.findOne({ referralCode: trimmed }).lean();
      if (referrer) {
        referralDiscountRate = (referrer.referralDiscountPct || 10) / 100;
      } else {
        console.warn(`Invalid referral code at checkout: ${trimmed}`);
      }
    }

    const quote = await computeQuote({ courseId, enrollmentType, participants, currency, couponCode, baseMajor, referralDiscountRate });

    // Validate client calculation vs backend calculation
    const backendTotalMinor = quote.expectedTotalMinor;
    const clientTotalMinor = clientCalculatedTotal ? Math.round(Number(clientCalculatedTotal) * 100) : backendTotalMinor;
    const priceMismatchPercent = backendTotalMinor > 0
      ? Math.abs((clientTotalMinor - backendTotalMinor) / backendTotalMinor) * 100
      : 0;

    if (priceMismatchPercent > 1) {
      // Log significant price mismatches (> 1%) for monitoring
      console.warn(`⚠️ Price mismatch for order ${generateOrderId()}:`, {
        courseId,
        enrollmentType,
        participants,
        couponCode: couponCode || 'none',
        currency,
        clientCalculatedTotal,
        clientCalculatedCouponDiscount,
        backendTotalMinor,
        clientTotalMinor,
        mismatchPercent: priceMismatchPercent.toFixed(2) + '%',
        couponApplied: quote.couponApplied,
        appliedCoupon: quote.couponCode || 'none',
      });
    }

    const frontendUrl = process.env.FRONTEND_URL || (process.env.WHITELISTED_URLS ? process.env.WHITELISTED_URLS.split(',')[0] : '');
    if (!frontendUrl) {
      return res.status(500).json({ error: 'Server misconfiguration: FRONTEND_URL/WHITELISTED_URLS not set' });
    }

    // Create order intent
    const orderId = generateOrderId();
    const expectedTotalMinor = quote.expectedTotalMinor;
    await PendingOrder.create({
      orderId,
      provider: 'stripe',
      courseId: String(quote.courseId),
      enrollmentType: quote.enrollmentType,
      participants: quote.participants,
      currency: quote.currency,
      basePriceMinor: quote.originalUnitMinor,
      unitAmountMinor: quote.unitAmountMinor,
      quantity: quote.quantity,
      expectedTotalMinor,
      enrollmentDiscountPercent: quote.discountPercent,
      couponApplied: quote.couponApplied,
      couponCode: quote.couponCode || null,
      couponDiscountPercent: quote.couponDiscountPercent,
      referralCode: referralCode ? referralCode.trim().toUpperCase() : null,
      referralDiscountPercent: quote.referralDiscountPercent,
      totalDiscountPercent: quote.totalDiscountPercent,
      learner: {
        fullName: learner?.fullName || '',
        email: learner?.email || '',
        phone: learner?.phone || '',
        city: learner?.city || '',
        trainingLocation: learner?.trainingLocation || '',
      },
      courseInfo: {
        title: courseInfo?.title || String(courseId),
        duration: courseInfo?.duration || '',
        time: courseInfo?.time || '',
      },
      utm: utm && typeof utm === 'object' ? utm : undefined,
    });

    // Save lead to DB before redirecting — captures abandoned checkouts too
    try {
      await User.create({
        name: learner?.fullName || '',
        email: learner?.email || '',
        phone: learner?.phone || '',
        courseTitle: courseInfo?.title || String(courseId),
        trainingLocation: learner?.trainingLocation || '',
        trainingType: enrollmentType || 'individual',
        price: Number.isFinite(Number(quote.expectedTotalMinor)) ? (quote.expectedTotalMinor / 100).toFixed(2) : '',
        currency: quote.currency?.toUpperCase(),
        orderId,
        status: 'pending-payment',
        utm: utm && typeof utm === 'object' ? utm : undefined,
      });
    } catch (dbErr) {
      console.error('Failed to save pre-payment lead:', dbErr);
      // Non-blocking — still proceed to Stripe
    }

    const session = await stripe.checkout.sessions.create({
      line_items: [
        {
          price_data: {
            currency: quote.currency,
            product_data: {
              name: `Course ${courseId} - ${enrollmentType}`,
            },
            unit_amount: quote.unitAmountMinor,
          },
          quantity: quote.quantity,
        },
      ],
      mode: 'payment',
      success_url: `${frontendUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${frontendUrl}/cancel`,
      metadata: {
        courseId: String(quote.courseId),
        enrollmentType: quote.enrollmentType,
        participants: String(quote.participants),
        currency: quote.currency,
        orderId,
        // minimal learner metadata to aid ops (full details in memory store)
        learnerEmail: learner?.email || '',
        learnerName: learner?.fullName || '',
      },
    });

    return res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
});

// Razorpay - Create order
app.post('/razorpay/checkout', checkoutLimiter, async (req, res) => {
  try {
    const { courseId, enrollmentType, participants, couponCode, currency, baseMajor, clientCalculatedTotal, clientCalculatedCouponDiscount, learner, courseInfo, referralCode, utm, paymentPlan } = req.body || {};

    if (!courseId || !enrollmentType) {
      return res.status(400).json({ error: 'Missing required fields: courseId, enrollmentType' });
    }

    let referralDiscountRate = 0;
    if (referralCode && typeof referralCode === 'string') {
      const trimmed = referralCode.trim().toUpperCase();
      const referrer = await User.findOne({ referralCode: trimmed }).lean();
      if (referrer) {
        referralDiscountRate = (referrer.referralDiscountPct || 10) / 100;
      } else {
        console.warn(`Invalid referral code at Razorpay checkout: ${trimmed}`);
      }
    }

    const quote = await computeQuote({ courseId, enrollmentType, participants, currency, couponCode, baseMajor, referralDiscountRate });

    // Interest-free two-instalment plan: same total, half now and half later. Eligibility is decided here
    // from the server's own quote, never from what the browser says.
    let plan = 'full';
    let payNowMinor = quote.expectedTotalMinor;
    let balanceMinor = 0;
    if (paymentPlan === 'two_instalment') {
      if (!instalmentEligible({ currency: quote.currency, enrollmentType: quote.enrollmentType, participants: quote.participants, totalMinor: quote.expectedTotalMinor })) {
        return res.status(400).json({ error: 'Instalments are not available for this enrolment' });
      }
      const split = splitInstalments(quote.expectedTotalMinor);
      plan = 'two_instalment';
      payNowMinor = split.first;
      balanceMinor = split.second;
    }

    const backendTotalMinor = quote.expectedTotalMinor;
    const clientTotalMinor = clientCalculatedTotal ? Math.round(Number(clientCalculatedTotal) * 100) : backendTotalMinor;
    const priceMismatchPercent = backendTotalMinor > 0
      ? Math.abs((clientTotalMinor - backendTotalMinor) / backendTotalMinor) * 100
      : 0;

    if (priceMismatchPercent > 1) {
      console.warn(`⚠️ Price mismatch for Razorpay order:`, {
        courseId, enrollmentType, participants, couponCode: couponCode || 'none', currency,
        clientCalculatedTotal, clientCalculatedCouponDiscount, backendTotalMinor, clientTotalMinor,
        mismatchPercent: priceMismatchPercent.toFixed(2) + '%',
        couponApplied: quote.couponApplied, appliedCoupon: quote.couponCode || 'none',
      });
    }

    const orderId = generateOrderId();

    const razorpayOrder = await razorpay.orders.create({
      amount: payNowMinor,
      currency: quote.currency.toUpperCase(),
      receipt: orderId,
      notes: {
        courseId: String(courseId),
        enrollmentType,
        learnerEmail: learner?.email || '',
        learnerName: learner?.fullName || '',
        paymentPlan: plan,
      },
    });

    await PendingOrder.create({
      orderId,
      provider: 'razorpay',
      razorpayOrderId: razorpayOrder.id,
      courseId: String(quote.courseId),
      enrollmentType: quote.enrollmentType,
      participants: quote.participants,
      currency: quote.currency,
      basePriceMinor: quote.originalUnitMinor,
      unitAmountMinor: quote.unitAmountMinor,
      quantity: quote.quantity,
      expectedTotalMinor: quote.expectedTotalMinor,
      paymentPlan: plan,
      ...(plan === 'two_instalment' && { firstInstalmentMinor: payNowMinor, secondInstalmentMinor: balanceMinor }),
      enrollmentDiscountPercent: quote.discountPercent,
      couponApplied: quote.couponApplied,
      couponCode: quote.couponCode || null,
      couponDiscountPercent: quote.couponDiscountPercent,
      referralCode: referralCode ? referralCode.trim().toUpperCase() : null,
      referralDiscountPercent: quote.referralDiscountPercent,
      totalDiscountPercent: quote.totalDiscountPercent,
      learner: {
        fullName: learner?.fullName || '',
        email: learner?.email || '',
        phone: learner?.phone || '',
        city: learner?.city || '',
        trainingLocation: learner?.trainingLocation || '',
      },
      courseInfo: {
        title: courseInfo?.title || String(courseId),
        duration: courseInfo?.duration || '',
        time: courseInfo?.time || '',
      },
      utm: utm && typeof utm === 'object' ? utm : undefined,
    });

    try {
      await User.create({
        name: learner?.fullName || '',
        email: learner?.email || '',
        phone: learner?.phone || '',
        courseTitle: courseInfo?.title || String(courseId),
        trainingLocation: learner?.trainingLocation || '',
        trainingType: enrollmentType || 'individual',
        price: Number.isFinite(Number(quote.expectedTotalMinor)) ? (quote.expectedTotalMinor / 100).toFixed(2) : '',
        currency: quote.currency?.toUpperCase(),
        orderId,
        status: 'pending-payment',
        utm: utm && typeof utm === 'object' ? utm : undefined,
      });
    } catch (dbErr) {
      console.error('Failed to save pre-payment lead:', dbErr);
    }

    return res.json({
      orderId,
      razorpayOrderId: razorpayOrder.id,
      amount: payNowMinor,
      paymentPlan: plan,
      balanceMinor,
      totalMinor: quote.expectedTotalMinor,
      currency: quote.currency.toUpperCase(),
      keyId: process.env.RAZORPAY_KEY_ID,
    });
  } catch (err) {
    console.error('Razorpay checkout error:', err);
    return res.status(500).json({ error: 'Failed to create Razorpay order' });
  }
});

// ---- CART CHECKOUT ENDPOINTS ----

// Stripe: multi-course cart checkout
app.post('/stripe/cart-checkout', checkoutLimiter, async (req, res) => {
  try {
    const { items, enrollmentType, participants, couponCode, referralCode, currency, learner, utm } = req.body || {};
    if (!items?.length || !enrollmentType) {
      return res.status(400).json({ error: 'Missing items or enrollmentType' });
    }

    let referralDiscountRate = 0;
    if (referralCode && typeof referralCode === 'string') {
      const trimmed = referralCode.trim().toUpperCase();
      const referrer = await User.findOne({ referralCode: trimmed }).lean();
      if (referrer) referralDiscountRate = (referrer.referralDiscountPct || 10) / 100;
    }

    const frontendUrl = process.env.FRONTEND_URL || (process.env.WHITELISTED_URLS ? process.env.WHITELISTED_URLS.split(',')[0] : '');
    const lineItems = [];
    const orderIds = [];

    for (const item of items) {
      const quote = await computeQuote({ courseId: item.courseId, enrollmentType, participants, currency, couponCode, referralDiscountRate });
      const orderId = generateOrderId();
      orderIds.push(orderId);
      lineItems.push({
        price_data: {
          currency: quote.currency,
          product_data: { name: item.courseTitle || item.courseId },
          unit_amount: quote.unitAmountMinor,
        },
        quantity: quote.quantity,
      });
      await PendingOrder.create({
        orderId, provider: 'stripe',
        courseId: String(item.courseId),
        enrollmentType: quote.enrollmentType, participants: quote.participants,
        currency: quote.currency,
        basePriceMinor: quote.originalUnitMinor, unitAmountMinor: quote.unitAmountMinor,
        quantity: quote.quantity, expectedTotalMinor: quote.expectedTotalMinor,
        enrollmentDiscountPercent: quote.discountPercent,
        couponApplied: quote.couponApplied, couponCode: quote.couponCode || null,
        couponDiscountPercent: quote.couponDiscountPercent,
        referralCode: referralCode ? referralCode.trim().toUpperCase() : null,
        referralDiscountPercent: quote.referralDiscountPercent,
        totalDiscountPercent: quote.totalDiscountPercent,
        learner: { fullName: learner?.fullName || '', email: learner?.email || '', phone: learner?.phone || '', city: learner?.city || '', trainingLocation: learner?.trainingLocation || '' },
        courseInfo: { title: item.courseTitle || String(item.courseId), duration: item.courseInfo?.duration || '', time: item.courseInfo?.time || '' },
        utm: utm && typeof utm === 'object' ? utm : undefined,
      });
    }

    const session = await stripe.checkout.sessions.create({
      line_items: lineItems,
      mode: 'payment',
      success_url: `${frontendUrl}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${frontendUrl}/cart`,
      metadata: { orderIds: JSON.stringify(orderIds), learnerEmail: learner?.email || '', learnerName: learner?.fullName || '' },
    });

    return res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe cart-checkout error:', err);
    return res.status(500).json({ error: 'Failed to create cart checkout session' });
  }
});

// Razorpay: multi-course cart checkout (single Razorpay order for combined total)
app.post('/razorpay/cart-checkout', checkoutLimiter, async (req, res) => {
  try {
    const { items, enrollmentType, participants, couponCode, referralCode, currency, learner, utm } = req.body || {};
    if (!items?.length || !enrollmentType) {
      return res.status(400).json({ error: 'Missing items or enrollmentType' });
    }

    let referralDiscountRate = 0;
    if (referralCode && typeof referralCode === 'string') {
      const trimmed = referralCode.trim().toUpperCase();
      const referrer = await User.findOne({ referralCode: trimmed }).lean();
      if (referrer) referralDiscountRate = (referrer.referralDiscountPct || 10) / 100;
    }

    const orderIds = [];
    let combinedTotalMinor = 0;
    let combinedCurrency = (currency || 'INR').toLowerCase();

    for (const item of items) {
      const quote = await computeQuote({ courseId: item.courseId, enrollmentType, participants, currency, couponCode, referralDiscountRate });
      const orderId = generateOrderId();
      orderIds.push(orderId);
      combinedTotalMinor += quote.expectedTotalMinor;
      combinedCurrency = quote.currency;
      await PendingOrder.create({
        orderId, provider: 'razorpay',
        courseId: String(item.courseId),
        enrollmentType: quote.enrollmentType, participants: quote.participants,
        currency: quote.currency,
        basePriceMinor: quote.originalUnitMinor, unitAmountMinor: quote.unitAmountMinor,
        quantity: quote.quantity, expectedTotalMinor: quote.expectedTotalMinor,
        enrollmentDiscountPercent: quote.discountPercent,
        couponApplied: quote.couponApplied, couponCode: quote.couponCode || null,
        couponDiscountPercent: quote.couponDiscountPercent,
        referralCode: referralCode ? referralCode.trim().toUpperCase() : null,
        referralDiscountPercent: quote.referralDiscountPercent,
        totalDiscountPercent: quote.totalDiscountPercent,
        learner: { fullName: learner?.fullName || '', email: learner?.email || '', phone: learner?.phone || '', city: learner?.city || '', trainingLocation: learner?.trainingLocation || '' },
        courseInfo: { title: item.courseTitle || String(item.courseId), duration: item.courseInfo?.duration || '', time: item.courseInfo?.time || '' },
        utm: utm && typeof utm === 'object' ? utm : undefined,
      });
    }

    // Update primary (first) order to store all orderIds for verify
    const primaryOrderId = orderIds[0];
    await PendingOrder.updateOne({ orderId: primaryOrderId }, { $set: { cartOrderIds: orderIds } });

    const razorpayOrder = await razorpay.orders.create({
      amount: combinedTotalMinor,
      currency: combinedCurrency.toUpperCase(),
      receipt: primaryOrderId,
      notes: { orderIds: orderIds.join(','), learnerEmail: learner?.email || '', learnerName: learner?.fullName || '' },
    });

    // Store razorpayOrderId on primary pending order
    await PendingOrder.updateOne({ orderId: primaryOrderId }, { $set: { razorpayOrderId: razorpayOrder.id } });

    return res.json({ orderIds, primaryOrderId, razorpayOrderId: razorpayOrder.id, amount: combinedTotalMinor, currency: combinedCurrency.toUpperCase(), keyId: process.env.RAZORPAY_KEY_ID });
  } catch (err) {
    console.error('Razorpay cart-checkout error:', err);
    return res.status(500).json({ error: 'Failed to create Razorpay cart order' });
  }
});

// ---- RAZORPAY VERIFY / SETTLE ----

const razorpaySignatureMatches = (razorpayOrderId, paymentId, signature) => {
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${razorpayOrderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// The signature only proves that some real payment exists. Read the payment back from Razorpay to
// confirm it belongs to this Razorpay order, went through, and was for the amount we expect.
async function razorpayPaymentMatches(paymentId, { razorpayOrderId, amountMinor }) {
  const payment = await razorpay.payments.fetch(paymentId);
  return payment.order_id === razorpayOrderId
    && ['captured', 'authorized'].includes(payment.status)
    && Number(payment.amount) === Number(amountMinor);
}

const expectedPayNowMinor = (order) =>
  order.paymentPlan === 'two_instalment' ? order.firstInstalmentMinor : order.expectedTotalMinor;

// Webhook-driven settles have no browser request: Meta then gets no client IP or cookies, only the order id.
const SERVER_SIDE_REQ = { headers: {}, body: {} };

// Archives one paid order, enrols the learner and sends receipts. Called by the browser verify and by the
// order.paid webhook, so the first to arrive wins the atomic claim and the other becomes a no-op.
async function finalizeRazorpayOrder(order, paymentId, req) {
  const orderId = order.orderId;
  const isPlan = order.paymentPlan === 'two_instalment';
  const paidNowMinor = expectedPayNowMinor(order);
  const paidAt = Date.now();

  const claim = await PendingOrder.updateOne(
    { orderId, status: { $ne: 'paid' } },
    { $set: { status: 'paid', paidAt, razorpayPaymentId: paymentId } },
  );
  if (!claim.modifiedCount) {
    await healUnenrolledPaidOrder(order, { paymentPlan: isPlan ? 'two_instalment' : 'full' });
    return { invoiceNumber: '', alreadyPaid: true };
  }

  // Archive to permanent Order collection
  const invoiceNumber = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${orderId.slice(-6).toUpperCase()}`;
  const dueAt = isPlan ? initialDueAt(paidAt) : null;
  try {
    await Order.create({
      ...order, _id: undefined, invoiceNumber, status: isPlan ? 'partially_paid' : 'paid', paidAt, razorpayPaymentId: paymentId,
      ...(isPlan && {
        amountPaidMinor: order.firstInstalmentMinor,
        instalments: [
          { seq: 1, amountMinor: order.firstInstalmentMinor, status: 'paid', paidAt: new Date(paidAt), razorpayPaymentId: paymentId, invoiceNumber },
          { seq: 2, amountMinor: order.secondInstalmentMinor, status: 'due', dueAt },
        ],
      }),
    });
  } catch (archiveErr) {
    console.error('Failed to archive Order:', archiveErr);
  }
  syncCrmOnOrderPaidSafely(order);
  sendMetaPurchase({
    req, eventId: orderId, valueMinor: paidNowMinor, currency: order.currency,
    contentIds: [order.courseId], numItems: 1,
    user: { name: order.learner?.fullName, email: order.learner?.email, phone: order.learner?.phone, country: order.learner?.country },
  });

  // Increment coupon usage if a coupon was applied
  if (order.couponCode) {
    await incrementCouponUsage(order.couponCode).catch(err =>
      console.error('Failed to increment coupon usage:', err)
    );
  }

  // What this payment actually collected (the first half on an instalment plan), for receipts and events.
  const paidNowMajorStr = (Number(paidNowMinor) / 100).toFixed(2);

  await enrolPaidOrder(order, { paymentPlan: isPlan ? 'two_instalment' : 'full' });

  try {
    if (order.learner?.email) {
      await sendEmail({
        from: fromAddresses.sales,
        to: order.learner.email,
        subject: `Payment Received - ${order.courseInfo?.title || 'Technohana Course'}`,
        html: generatePaymentSuccessEmail({
          name: order.learner.fullName,
          courseTitle: order.courseInfo?.title,
          amountMajor: paidNowMajorStr,
          currency: order.currency,
          enrollmentType: order.enrollmentType,
          participants: order.participants,
          trainingLocation: order.learner.trainingLocation,
          ...(isPlan && {
            balanceMajor: (Number(order.secondInstalmentMinor) / 100).toFixed(2),
            balanceDueDate: new Date(dueAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }),
          }),
        }),
      });
    }
    await sendEmail({
      from: fromAddresses.sales,
      to: process.env.MAIL_TO,
      subject: `New Paid Enrollment - ${order.courseInfo?.title || order.courseId}${isPlan ? ' (instalment 1 of 2)' : ''}`,
      html: generateEnrollmentDetailsForSales({
        orderId,
        learner: order.learner,
        courseInfo: order.courseInfo,
        amountMinor: paidNowMinor,
        currency: order.currency,
        enrollmentType: order.enrollmentType,
        participants: order.participants,
      }),
    });
  } catch (mailErr) {
    console.error('Email send failed after Razorpay payment:', mailErr);
  }

  // Emit campaign event for automation (welcome emails, etc.)
  try {
    emitCampaignEvent(CAMPAIGN_EVENTS.PAYMENT_RECEIVED, {
      email: order.learner.email,
      name: order.learner.fullName,
      courseTitle: order.courseInfo?.title,
      amount: paidNowMajorStr,
      currency: order.currency,
    });
    // Also emit enrollment complete event
    emitCampaignEvent(CAMPAIGN_EVENTS.ENROLLMENT_COMPLETE, {
      email: order.learner.email,
      name: order.learner.fullName,
      courseTitle: order.courseInfo?.title,
      enrolledAt: new Date(),
    });
  } catch (eventErr) {
    console.error('Failed to emit payment event:', eventErr);
    // Non-blocking — payment is confirmed regardless of event emission
  }

  return { invoiceNumber };
}

// Same as finalizeRazorpayOrder for a multi-course cart: one Razorpay payment settles every cart order.
async function finalizeRazorpayCart(cartOrders, primaryOrderId, paymentId, req) {
  const paidAt = Date.now();
  const cartPurchase = { valueMinor: 0, contentIds: [], currency: null, learner: null };
  for (const order of cartOrders) {
    const orderId = order.orderId;
    const claim = await PendingOrder.updateOne(
      { orderId, status: { $ne: 'paid' } },
      { $set: { status: 'paid', paidAt, razorpayPaymentId: paymentId } },
    );
    if (!claim.modifiedCount) {
      await healUnenrolledPaidOrder(order);
      continue;
    }
    const invoiceNumber = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${orderId.slice(-6).toUpperCase()}`;
    try {
      await Order.create({ ...order, _id: undefined, invoiceNumber, status: 'paid', paidAt, razorpayPaymentId: paymentId });
    } catch { /* duplicate, skip */ }
    syncCrmOnOrderPaidSafely(order);
    cartPurchase.valueMinor += Number(order.expectedTotalMinor) || 0;
    cartPurchase.contentIds.push(order.courseId);
    cartPurchase.currency ||= order.currency;
    cartPurchase.learner ||= order.learner;
    if (order.couponCode) await incrementCouponUsage(order.couponCode).catch(() => {});
    await enrolPaidOrder(order);
    const amountMajorStr = (order.expectedTotalMinor / 100).toFixed(2);
    if (order.learner?.email) {
      try {
        await sendEmail({ from: fromAddresses.sales, to: order.learner.email, subject: `Payment Received - ${order.courseInfo?.title || 'Technohana Course'}`, html: generatePaymentSuccessEmail({ name: order.learner.fullName, courseTitle: order.courseInfo?.title, amountMajor: amountMajorStr, currency: order.currency, enrollmentType: order.enrollmentType, participants: order.participants, trainingLocation: order.learner.trainingLocation }) });
      } catch { /* non-blocking */ }
    }
  }

  if (cartPurchase.contentIds.length) {
    sendMetaPurchase({
      req, eventId: primaryOrderId, valueMinor: cartPurchase.valueMinor, currency: cartPurchase.currency,
      contentIds: cartPurchase.contentIds, numItems: cartPurchase.contentIds.length,
      user: { name: cartPurchase.learner?.fullName, email: cartPurchase.learner?.email, phone: cartPurchase.learner?.phone, country: cartPurchase.learner?.country },
    });
  }
}

// Loads the cart that a Razorpay order pays for. The server's own record decides which orders are in the
// cart and what they cost; whatever order ids the browser sends are never trusted for either.
async function loadRazorpayCart(razorpayOrderId, primaryOrderId) {
  const primary = await PendingOrder.findOne({ orderId: primaryOrderId, razorpayOrderId }).lean();
  if (!primary?.cartOrderIds?.length) return null;
  const orders = await PendingOrder.find({ orderId: { $in: primary.cartOrderIds } }).lean();
  if (orders.length !== primary.cartOrderIds.length) return null;
  return { orders, totalMinor: orders.reduce((sum, o) => sum + (Number(o.expectedTotalMinor) || 0), 0) };
}

// Called by the order.paid webhook (see handleRazorpayWebhook): settles whatever the Razorpay order paid for,
// so a learner who paid and then closed the tab is still enrolled. Orders it does not know are ignored.
async function settleRazorpayOrderPaid({ razorpayOrderId, paymentId, amountMinor }) {
  const order = await PendingOrder.findOne({ razorpayOrderId }).lean();
  if (!order) return { settled: false, reason: 'unknown-order' };

  if (order.cartOrderIds?.length) {
    const cart = await loadRazorpayCart(razorpayOrderId, order.orderId);
    if (!cart) return { settled: false, reason: 'unknown-cart' };
    if (cart.totalMinor !== Number(amountMinor)) {
      console.error(`[razorpay-webhook] cart ${order.orderId}: paid ${amountMinor} but the cart is ${cart.totalMinor}; not settled`);
      return { settled: false, reason: 'amount-mismatch' };
    }
    await finalizeRazorpayCart(cart.orders, order.orderId, paymentId, SERVER_SIDE_REQ);
    return { settled: true };
  }

  if (expectedPayNowMinor(order) !== Number(amountMinor)) {
    console.error(`[razorpay-webhook] ${order.orderId}: paid ${amountMinor} but expected ${expectedPayNowMinor(order)}; not settled`);
    return { settled: false, reason: 'amount-mismatch' };
  }
  await finalizeRazorpayOrder(order, paymentId, SERVER_SIDE_REQ);
  return { settled: true };
}

// Razorpay: verify cart payment — marks all cart orders paid
app.post('/razorpay/cart-verify', checkoutLimiter, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderIds } = req.body || {};
    // The first id is the primary order (see /razorpay/cart-checkout); loadRazorpayCart checks it against the Razorpay order.
    const primaryOrderId = String(req.body?.primaryOrderId || orderIds?.[0] || '');
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !orderIds?.length) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (!razorpaySignatureMatches(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
      return res.status(400).json({ error: 'Invalid payment signature' });
    }

    const cart = await loadRazorpayCart(razorpay_order_id, primaryOrderId);
    if (!cart) return res.status(404).json({ error: 'Cart order not found' });

    if (cart.orders.some((o) => o.status !== 'paid')) {
      const ok = await razorpayPaymentMatches(razorpay_payment_id, { razorpayOrderId: razorpay_order_id, amountMinor: cart.totalMinor });
      if (!ok) {
        console.error(`Cart payment mismatch for ${primaryOrderId}: payment ${razorpay_payment_id} does not match order ${razorpay_order_id} / ${cart.totalMinor}`);
        return res.status(400).json({ error: 'Payment does not match this cart' });
      }
    }
    // Also runs for an already-paid cart: finalize then finishes any enrolment an earlier attempt left undone.
    await finalizeRazorpayCart(cart.orders, primaryOrderId, razorpay_payment_id, req);

    return res.json({ success: true, primaryOrderId });
  } catch (err) {
    console.error('Razorpay cart-verify error:', err);
    return res.status(500).json({ error: 'Cart payment verification failed' });
  }
});

// ---- END CART CHECKOUT ENDPOINTS ----

// Razorpay - Verify payment signature and mark paid
app.post('/razorpay/verify', checkoutLimiter, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body || {};

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !orderId) {
      return res.status(400).json({ error: 'Missing required payment verification fields' });
    }

    if (!razorpaySignatureMatches(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
      return res.status(400).json({ error: 'Invalid payment signature' });
    }

    const order = await PendingOrder.findOne({ orderId }).lean();
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }
    // A valid signature on someone else's Razorpay order must not settle this one.
    if (order.razorpayOrderId !== razorpay_order_id) {
      console.error(`Razorpay order mismatch for ${orderId}: got ${razorpay_order_id}, expected ${order.razorpayOrderId}`);
      return res.status(400).json({ error: 'Payment does not belong to this order' });
    }

    if (order.status !== 'paid') {
      // The amount is read back from Razorpay: the signature does not say how much was paid.
      const ok = await razorpayPaymentMatches(razorpay_payment_id, { razorpayOrderId: razorpay_order_id, amountMinor: expectedPayNowMinor(order) });
      if (!ok) {
        console.error(`Payment mismatch for ${orderId}: payment ${razorpay_payment_id} does not match order ${razorpay_order_id} / ${expectedPayNowMinor(order)}`);
        return res.status(400).json({ error: 'Payment amount does not match this order' });
      }
    }
    // Also runs for an already-paid order: finalize then finishes an enrolment an earlier attempt left undone.
    const { invoiceNumber } = await finalizeRazorpayOrder(order, razorpay_payment_id, req);

    return res.json({ success: true, orderId, invoiceNumber });
  } catch (err) {
    console.error('Razorpay verify error:', err);
    return res.status(500).json({ error: 'Payment verification failed' });
  }
});

// Payment-confirm endpoint: verify session and send emails
app.post('/payments/confirm', checkoutLimiter, async (req, res) => {
  try {
    const { session_id: sessionId } = req.body || {};
    if (!sessionId) {
      return res.status(400).json({ error: 'Missing session_id' });
    }

    // Retrieve the session from Stripe
    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const amountTotal = session?.amount_total;
    const currency = session?.currency;
    const paymentStatus = session?.payment_status;

    if (paymentStatus !== 'paid') {
      return res.status(400).json({ error: 'Payment not completed' });
    }

    // Cart checkout: session has orderIds array in metadata
    const rawOrderIds = session?.metadata?.orderIds;
    if (rawOrderIds) {
      let parsedIds = [];
      try { parsedIds = JSON.parse(rawOrderIds); } catch { /* ignore */ }
      const paidAt = Date.now();
      let firstInvoiceNumber = '';
      for (const oid of parsedIds) {
        const o = await PendingOrder.findOneAndUpdate({ orderId: oid, status: { $ne: 'paid' } }, { $set: { status: 'paid', paidAt } }).lean();
        if (!o) continue;
        const inv = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${oid.slice(-6).toUpperCase()}`;
        if (!firstInvoiceNumber) firstInvoiceNumber = inv;
        try { await Order.create({ ...o, _id: undefined, invoiceNumber: inv, status: 'paid', paidAt }); } catch { /* dup */ }
        syncCrmOnOrderPaidSafely(o);
        if (o.couponCode) await incrementCouponUsage(o.couponCode).catch(() => {});
        const enrollmentToken = encryptToken({ orderId: oid, email: o.learner.email, paidAt });
        const amtStr = (o.expectedTotalMinor / 100).toFixed(2);
        try {
          const updated = await User.findOneAndUpdate({ orderId: oid }, { status: 'enrolled', price: amtStr, enrollmentToken, enrolledAt: new Date() }, { new: true });
          if (!updated) await User.create({ name: o.learner.fullName, email: o.learner.email, phone: o.learner.phone, courseTitle: o.courseInfo.title, trainingLocation: o.learner.trainingLocation, trainingType: o.enrollmentType, price: amtStr, currency: o.currency?.toUpperCase(), orderId: oid, status: 'enrolled', enrollmentToken, enrolledAt: new Date() });
        } catch { /* non-blocking */ }
        if (o.learner?.email) {
          try { await sendEmail({ from: fromAddresses.sales, to: o.learner.email, subject: `Payment Received - ${o.courseInfo?.title || 'Technohana Course'}`, html: generatePaymentSuccessEmail({ name: o.learner.fullName, courseTitle: o.courseInfo?.title, amountMajor: amtStr, currency: o.currency, enrollmentType: o.enrollmentType, participants: o.participants, trainingLocation: o.learner.trainingLocation }) }); } catch { /* non-blocking */ }
        }
      }
      return res.json({ success: true, orderId: parsedIds[0], invoiceNumber: firstInvoiceNumber });
    }

    // Single order checkout
    const orderId = session?.metadata?.orderId;
    const order = orderId ? await PendingOrder.findOne({ orderId }).lean() : null;
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }
    if (order.expectedTotalMinor !== amountTotal || order.currency !== currency) {
      return res.status(400).json({ error: 'Amount or currency mismatch' });
    }

    // Mark order paid if not already
    let invoiceNumber = '';
    const paidAt = Date.now();
    const claimed = await PendingOrder.findOneAndUpdate({ orderId, status: { $ne: 'paid' } }, { $set: { status: 'paid', paidAt } });
    if (claimed) {

      // Archive to permanent Order collection
      invoiceNumber = `INV-${new Date().toISOString().slice(0, 7).replace('-', '')}-${orderId.slice(-6).toUpperCase()}`;
      try {
        await Order.create({ ...order, _id: undefined, invoiceNumber, status: 'paid', paidAt });
      } catch (archiveErr) {
        console.error('Failed to archive Order:', archiveErr);
      }
      syncCrmOnOrderPaidSafely(order);

      // Increment coupon usage if a coupon was applied
      if (order.couponCode) {
        await incrementCouponUsage(order.couponCode).catch(err =>
          console.error('Failed to increment coupon usage:', err)
        );
      }

      // Generate enrollment token
      const enrollmentToken = encryptToken({ orderId, email: order.learner.email, timestamp: Date.now() });

      // Upgrade the pre-payment lead to enrolled; fallback to create if missing
      try {
        const amountMajorStr = Number.isFinite(Number(amountTotal))
          ? (Number(amountTotal) / 100).toFixed(2)
          : '';
        const updated = await User.findOneAndUpdate(
          { orderId },
          {
            status: 'enrolled',
            price: amountMajorStr,
            enrollmentToken,
            enrolledAt: new Date()
          },
          { new: true }
        );
        if (!updated) {
          // Pre-payment save may have failed — create fresh record
          await User.create({
            name: order.learner.fullName,
            email: order.learner.email,
            phone: order.learner.phone,
            courseTitle: order.courseInfo.title,
            trainingLocation: order.learner.trainingLocation,
            trainingType: order.enrollmentType,
            price: amountMajorStr,
            currency: order.currency?.toUpperCase(),
            orderId,
            status: 'enrolled',
            enrollmentToken,
            enrolledAt: new Date()
          });
        }
      } catch (dbErr) {
        console.error('Failed to update enrollment lead in DB:', dbErr);
        // Non-blocking — payment is confirmed, we still send emails
      }
    }

    // Send emails
    try {
      const amountMajor = Number.isFinite(Number(amountTotal)) ? (Number(amountTotal) / 100).toFixed(2) : '';
      if (order.learner?.email) {
        await sendEmail({
          from: fromAddresses.sales,
          to: order.learner.email,
          subject: `Payment Received - ${order.courseInfo?.title || 'Technohana Course'}`,
          html: generatePaymentSuccessEmail({
            name: order.learner.fullName,
            courseTitle: order.courseInfo?.title,
            amountMajor,
            currency,
            enrollmentType: order.enrollmentType,
            participants: order.participants,
            trainingLocation: order.learner.trainingLocation,
          }),
        });
      }

      await sendEmail({
        from: fromAddresses.sales,
        to: process.env.MAIL_TO,
        subject: `New Paid Enrollment - ${order.courseInfo?.title || order.courseId}`,
        html: generateEnrollmentDetailsForSales({
          orderId,
          learner: order.learner,
          courseInfo: order.courseInfo,
          amountMinor: amountTotal,
          currency,
          enrollmentType: order.enrollmentType,
          participants: order.participants,
        }),
      });
    } catch (mailErr) {
      console.error('Email send failed:', mailErr);
      return res.status(500).json({ error: 'Failed to send emails' });
    }

    // Emit campaign event for automation (welcome emails, etc.)
    try {
      emitCampaignEvent(CAMPAIGN_EVENTS.PAYMENT_RECEIVED, {
        email: order.learner.email,
        name: order.learner.fullName,
        courseTitle: order.courseInfo?.title,
        amount: amountMajor,
        currency,
      });
      // Also emit enrollment complete event
      emitCampaignEvent(CAMPAIGN_EVENTS.ENROLLMENT_COMPLETE, {
        email: order.learner.email,
        name: order.learner.fullName,
        courseTitle: order.courseInfo?.title,
        enrolledAt: new Date(),
      });
    } catch (eventErr) {
      console.error('Failed to emit payment event:', eventErr);
      // Non-blocking — payment is confirmed regardless of event emission
    }

    return res.json({ success: true, orderId, invoiceNumber });
  } catch (err) {
    console.error('payments/confirm error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Get order details by orderId — requires ownership: logged-in user's email must match the order
app.get('/payments/order/:orderId', authenticateJWT, async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!orderId) {
      return res.status(400).json({ error: 'Missing orderId' });
    }

    const order = (await Order.findOne({ orderId }).lean()) || (await PendingOrder.findOne({ orderId }).lean());
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }

    if (order.learner?.email !== req.user?.email) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    return res.json({
      orderId: order.orderId,
      invoiceNumber: order.invoiceNumber || '',
      courseId: order.courseId,
      courseInfo: order.courseInfo,
      learner: order.learner,
      enrollmentType: order.enrollmentType,
      participants: order.participants,
      currency: order.currency,
      basePriceMinor: order.basePriceMinor,
      unitAmountMinor: order.unitAmountMinor,
      quantity: order.quantity,
      expectedTotalMinor: order.expectedTotalMinor,
      enrollmentDiscountPercent: order.enrollmentDiscountPercent,
      couponCode: order.couponCode,
      couponDiscountPercent: order.couponDiscountPercent,
      referralDiscountPercent: order.referralDiscountPercent,
      totalDiscountPercent: order.totalDiscountPercent,
      status: order.status,
      paymentPlan: order.paymentPlan || 'full',
      amountPaidMinor: order.amountPaidMinor,
      instalments: order.instalments,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
    });
  } catch (err) {
    console.error('Get order error:', err);
    return res.status(500).json({ error: 'Failed to retrieve order' });
  }
});

// Get all paid orders for the authenticated learner
app.get('/payments/my-orders', authenticateJWT, async (req, res) => {
  try {
    const email = req.user?.email;
    if (!email) return res.status(401).json({ error: 'Unauthorized' });
    const orders = await Order.find({ 'learner.email': email }).sort({ paidAt: -1 }).lean();
    return res.json(orders.map(o => ({
      orderId: o.orderId,
      invoiceNumber: o.invoiceNumber,
      courseInfo: o.courseInfo,
      enrollmentType: o.enrollmentType,
      participants: o.participants,
      currency: o.currency,
      expectedTotalMinor: o.expectedTotalMinor,
      basePriceMinor: o.basePriceMinor,
      unitAmountMinor: o.unitAmountMinor,
      enrollmentDiscountPercent: o.enrollmentDiscountPercent,
      couponCode: o.couponCode,
      couponDiscountPercent: o.couponDiscountPercent,
      referralDiscountPercent: o.referralDiscountPercent,
      totalDiscountPercent: o.totalDiscountPercent,
      learner: o.learner,
      status: o.status,
      paymentPlan: o.paymentPlan || 'full',
      amountPaidMinor: o.amountPaidMinor,
      instalments: o.instalments?.map((i) => ({ seq: i.seq, amountMinor: i.amountMinor, dueAt: i.dueAt, status: i.status, paidAt: i.paidAt, invoiceNumber: i.invoiceNumber })),
      paidAt: o.paidAt,
      createdAt: o.createdAt,
    })));
  } catch (err) {
    console.error('my-orders error:', err);
    return res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// Stripe Webhook - must use raw body for signature verification
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const orderId = session.metadata?.orderId;
    const amountTotal = session.amount_total; // total in minor units
    const currency = session.currency;

    if (orderId) {
      const order = await PendingOrder.findOne({ orderId }).lean();
      if (order) {
        if (order.expectedTotalMinor === amountTotal && order.currency === currency) {
          await PendingOrder.updateOne({ orderId }, { $set: { status: 'paid', paidAt: Date.now() } });
          console.log('Order marked paid:', orderId);
        } else {
          console.warn('Order totals mismatch. Expected:', order.expectedTotalMinor, 'Got:', amountTotal);
          await PendingOrder.updateOne({ orderId }, { $set: { status: 'mismatch' } });
        }
      }
    }

    // Cart checkout: metadata has orderIds (plural) instead of orderId
    const rawOrderIds = session.metadata?.orderIds;
    if (!orderId && rawOrderIds) {
      let ids = [];
      try { ids = JSON.parse(rawOrderIds); } catch { /* ignore */ }
      const paidAt = Date.now();
      for (const oid of ids) {
        await PendingOrder.updateOne(
          { orderId: oid, status: { $ne: 'paid' } },
          { $set: { status: 'paid', paidAt } }
        );
      }
      console.log('Cart orders marked paid via webhook:', ids);
    }
  }

  res.json({ received: true });
});

// ─── UTM Attribution Report ───────────────────────────────────────────────────

app.get('/admin/ads/performance', authenticateAdmin, requirePage("utm-report"), getAdPerformanceHandler);

app.get('/admin/utm-report', authenticateAdmin, requirePage("utm-report"), async (req, res) => {
  try {
    const { from, to } = req.query;
    const isValidDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
    if (from && !isValidDate(from)) return res.status(400).json({ message: "Invalid 'from' date. Use YYYY-MM-DD." });
    if (to && !isValidDate(to)) return res.status(400).json({ message: "Invalid 'to' date. Use YYYY-MM-DD." });
    const dateFilter = {};
    if (from) dateFilter.$gte = new Date(from);
    if (to) {
      const end = new Date(to);
      end.setHours(23, 59, 59, 999);
      dateFilter.$lte = end;
    }

    const enquiryMatch = { ...(from || to ? { createdAt: dateFilter } : {}) };
    const enrollmentMatch = {
      status: { $in: ['enrolled', 'in-progress', 'completed', 'pending-payment'] },
      ...(from || to ? { createdAt: dateFilter } : {}),
    };

    const orderMatch = { status: 'paid', ...(from || to ? { createdAt: dateFilter } : {}) };

    const [enquiryRows, enrollmentRows, orderRows, totalEnquiries] = await Promise.all([
      Enquiry.aggregate([
        { $match: { ...enquiryMatch, 'utm.utm_source': { $exists: true } } },
        {
          $group: {
            // Same (none) defaults as the User/Order groups so a source-only
            // enquiry merges into the same row as its checkouts and orders.
            _id: {
              source: '$utm.utm_source',
              medium: { $ifNull: ['$utm.utm_medium', '(none)'] },
              campaign: { $ifNull: ['$utm.utm_campaign', '(none)'] },
            },
            enquiries: { $sum: 1 },
          },
        },
        { $sort: { enquiries: -1 } },
      ]),
      User.aggregate([
        { $match: enrollmentMatch },
        {
          $group: {
            _id: {
              source: { $ifNull: ['$utm.utm_source', '(direct)'] },
              medium: { $ifNull: ['$utm.utm_medium', '(none)'] },
              campaign: { $ifNull: ['$utm.utm_campaign', '(none)'] },
            },
            leads: { $sum: 1 },
            enrolled: {
              $sum: {
                $cond: [{ $in: ['$status', ['enrolled', 'in-progress', 'completed']] }, 1, 0],
              },
            },
          },
        },
        { $sort: { leads: -1 } },
      ]),
      Order.aggregate([
        { $match: orderMatch },
        {
          $group: {
            _id: {
              source: { $ifNull: ['$utm.utm_source', '(direct)'] },
              medium: { $ifNull: ['$utm.utm_medium', '(none)'] },
              campaign: { $ifNull: ['$utm.utm_campaign', '(none)'] },
              currency: { $toUpper: { $ifNull: ['$currency', 'INR'] } },
            },
            orders: { $sum: 1 },
            revenueMinor: { $sum: { $ifNull: ['$expectedTotalMinor', 0] } },
          },
        },
      ]),
      Enquiry.countDocuments(enquiryMatch),
    ]);

    // Merge enquiry, enrollment and paid-order rows by source/medium/campaign key.
    // Revenue stays per currency — minor units aren't comparable across currencies.
    const map = new Map();
    const rowFor = ({ source, medium, campaign }) => {
      const key = `${source}|${medium}|${campaign}`;
      if (!map.has(key)) {
        map.set(key, { source, medium, campaign, enquiries: 0, leads: 0, enrolled: 0, orders: 0, revenueByCurrency: {} });
      }
      return map.get(key);
    };
    for (const row of enrollmentRows) {
      Object.assign(rowFor(row._id), { leads: row.leads, enrolled: row.enrolled });
    }
    for (const row of enquiryRows) {
      rowFor(row._id).enquiries = row.enquiries;
    }
    const revenueByCurrency = {};
    for (const row of orderRows) {
      const target = rowFor(row._id);
      const { currency } = row._id;
      target.orders += row.orders;
      target.revenueByCurrency[currency] = (target.revenueByCurrency[currency] || 0) + row.revenueMinor;
      revenueByCurrency[currency] = (revenueByCurrency[currency] || 0) + row.revenueMinor;
    }

    const rows = Array.from(map.values()).sort(
      (a, b) => (b.orders - a.orders) || ((b.enquiries + b.leads) - (a.enquiries + a.leads))
    );
    const summary = {
      // All enquiries in range, including ones that arrived without UTM params.
      enquiries: totalEnquiries,
      checkouts: rows.reduce((s, r) => s + r.leads, 0),
      enrolled: rows.reduce((s, r) => s + r.enrolled, 0),
      orders: rows.reduce((s, r) => s + r.orders, 0),
      revenueByCurrency,
    };
    res.json({ rows, summary });
  } catch (err) {
    console.error('[UTM Report] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- ROUTES ---
// We can now safely use our routes
app.use('/', authRoutes);
app.use('/', enquiryRoutes);
app.use('/', enrollmentRoutes);
app.use('/', subscriptionRoutes);
app.use("/", blogRoutes);
app.use("/", chatRoutes);
app.use("/", courseRoutes);
app.use("/admin", adminRoutes);
app.use("/admin", adminTrainingRoutes);
app.use("/api", courseViewRoutes);
app.use("/admin", courseViewRoutes);
app.use("/api/referral", referralRoutes);
app.use("/api/question-comments", questionCommentRoutes);
app.use("/api/ai-reports", aiToolReportRoutes);
app.use("/api/abandoned-enrollment", abandonedEnrollmentRoutes);
app.use("/", testimonialRoutes);
app.use("/", assessmentResultRoutes);
app.use("/admin", seoGeoRoutes);
app.use("/admin/seo", seoOpsRoutes);
app.use("/admin/seo-intel", seoIntelRoutes);
app.use("/admin/content-factory", contentFactoryRoutes);
app.use("/admin/content-factory-external", contentFactoryExternalRoutes);
// Course Factory is disabled unless COURSE_FACTORY_ENABLED=true (it triggers paid AI generation)
if (process.env.COURSE_FACTORY_ENABLED === "true") {
  app.use("/admin/course-factory", courseFactoryRoutes);
}
app.use("/admin/ad-creative-factory", adCreativeFactoryRoutes);
app.use("/admin/social-factory", socialFactoryRoutes);
app.use("/admin/instagram-triggers", igCommentTriggerRoutes);
app.use("/admin/global-search", globalSearchRoutes);
app.use("/admin/marketing-calendar", marketingCalendarRoutes);
app.use("/admin/news-radar", newsRadarRoutes);
app.use("/academy", academyRoutes);
app.use("/admin/seo/topic-clusters", seoTopicClusterRoutes);
app.use("/admin/seo/internal-links", internalLinkRecommendationRoutes);
app.use("/admin/authors", authorRoutes);
app.use("/", leadCaptureRoutes);
app.use("/instructor", instructorRoutes);
app.use("/instructor", instructorTeachingRoutes);
app.use("/", skillsGapRoutes);
app.use("/", careerRoutes);
app.use("/api/crm/auth", crmAuthRoutes);
// Public requirements form a lead opens from a personal link (token-authenticated, rate limited).
app.use("/api/crm-public/discovery", crmDiscoveryRoutes);
// Client portal: personal link per project, token-authenticated and rate limited.
app.use("/api/crm-public/portal", crmPortalRoutes);
// Zoho redirects the browser here (no Bearer token) — the signed `state` authenticates it.
app.get("/api/crm/zoho/callback", handleZohoCallback);
// LinkedIn redirects the browser here the same way — signed `state` authenticates it.
app.get("/api/crm/linkedin/callback", handleLinkedinCallback);
app.use("/api/crm", authenticateCrm, crmRoutes);

// ─── Campaign Automation ───────────────────────────────────────────────────────

// POST /razorpay/webhook - Razorpay payment_link.paid for the second instalment. Raw body is needed to
// verify the x-razorpay-signature (see handleRazorpayWebhook).
app.post('/razorpay/webhook', express.raw({ type: 'application/json' }), (req, res) => handleRazorpayWebhook(req, res, { settleOrder: settleRazorpayOrderPaid }));

// POST /webhooks/resend - Webhook for Resend email events (opened, clicked, bounced, etc.)
// Raw body required for svix signature verification inside handleResendWebhook.
app.post("/webhooks/resend", express.raw({ type: "application/json" }), handleResendWebhook);

// Meta Lead Ads (Facebook/Instagram instant forms) → CRM leads
app.use("/webhooks/meta-leads", metaWebhookRoutes);
app.use("/webhooks/whatsapp", whatsappWebhookRoutes);

// Register campaign event listeners (enrollment, referral, payment, etc.)
registerCampaignEventListeners();

// Schedule Phase 5 SEO Intelligence background jobs (daily GSC/GA4 sync,
// weekly crawl + executive report, monthly score recalc). Bull dedupes
// repeatables by cron+data, so calling this on every boot is safe.
import("./services/seoIntelQueue.js")
  .then(({ scheduleSeoIntelRepeatables }) => scheduleSeoIntelRepeatables())
  .catch((err) => console.error("[SEO Intel] failed to schedule repeatables:", err.message));

// Schedule Phase 6 Backlink Intelligence background jobs (weekly link
// verification, more added in later stages). Same dedupe-safe pattern.
import("./services/backlinkQueue.js")
  .then(({ scheduleBacklinkRepeatables }) => scheduleBacklinkRepeatables())
  .catch((err) => console.error("[Backlink Queue] failed to schedule repeatables:", err.message));

// Schedule AI Content Factory background jobs (daily planning run at 5am).
// Same dedupe-safe pattern — checks automationStatus itself before doing work.
import("./services/contentFactory/contentFactoryQueue.js")
  .then(({ scheduleContentFactoryRepeatables }) => scheduleContentFactoryRepeatables())
  .catch((err) => console.error("[Content Factory Queue] failed to schedule repeatables:", err.message));

// Hourly AI news collection for the News Radar (Social Factory).
import("./services/newsRadarQueue.js")
  .then(({ scheduleNewsRadarRepeatable }) => scheduleNewsRadarRepeatable())
  .catch((err) => console.error("[News Radar Queue] failed to schedule repeatable:", err.message));

// Schedule Campaign Opportunity Engine background job (daily scan at 6am).
// Same dedupe-safe pattern as the content factory's planning queue.
import("./services/emailMarketing/campaignOpportunityQueue.js")
  .then(({ scheduleCampaignOpportunityRepeatable }) => scheduleCampaignOpportunityRepeatable())
  .catch((err) => console.error("[Campaign Opportunity Queue] failed to schedule repeatables:", err.message));

// Refresh the Instagram long-lived token before it expires (daily 10am IST + shortly after boot).
import("./services/instagramTokenQueue.js")
  .then(({ scheduleInstagramTokenRepeatable }) => scheduleInstagramTokenRepeatable())
  .catch((err) => console.error("[Instagram Token Queue] failed to schedule repeatable:", err.message));

// CRM daily report email to admins (7pm IST), same dedupe-safe Bull pattern.
import("./services/crmDailyReportQueue.js")
  .then(({ scheduleCrmDailyReportRepeatable }) => scheduleCrmDailyReportRepeatable())
  .catch((err) => console.error("[CRM Daily Report Queue] failed to schedule repeatable:", err.message));

// Zoho Mail inbound sync (replies from leads → CRM timeline), every 2 minutes. No-op without connections.
import("./services/zohoMailSyncQueue.js")
  .then(({ scheduleZohoMailSyncRepeatable }) => scheduleZohoMailSyncRepeatable())
  .catch((err) => console.error("[Zoho Mail Sync Queue] failed to schedule repeatable:", err.message));

// LinkedIn Lead Gen Form polling, every 10 minutes. No-op until an ad account is connected.
import("./services/linkedinLeadQueue.js")
  .then(({ scheduleLinkedInLeadSyncRepeatable }) => scheduleLinkedInLeadSyncRepeatable())
  .catch((err) => console.error("[LinkedIn Lead Queue] failed to schedule repeatable:", err.message));

// CRM task reminders (every 15 min) and each rep's 9am IST digest.
import("./services/crmReminderQueue.js")
  .then(({ scheduleCrmReminders }) => scheduleCrmReminders())
  .catch((err) => console.error("[CRM Reminder Queue] failed to schedule repeatables:", err.message));

// Interest-free instalments (9am IST): remind before and on the due date, hold access after the grace period.
import("./services/instalmentQueue.js")
  .then(({ scheduleInstalmentChecks }) => scheduleInstalmentChecks())
  .catch((err) => console.error("[Instalment Queue] failed to schedule repeatables:", err.message));

// Abandoned enrollments become CRM call leads (hourly, idempotent).
import("./services/abandonedLeadQueue.js")
  .then(({ scheduleAbandonedLeadRepeatable }) => scheduleAbandonedLeadRepeatable())
  .catch((err) => console.error("[Abandoned Lead Queue] failed to schedule repeatable:", err.message));

// Trainer attendance reminder (10am IST): sessions ended 12h+ ago with no attendance.
import("./services/trainerReminderQueue.js")
  .then(({ scheduleTrainerReminderRepeatable }) => scheduleTrainerReminderRepeatable())
  .catch((err) => console.error("[Trainer Reminder Queue] failed to schedule repeatable:", err.message));

import("./services/linkedinPublish.js")
  .then(({ startSocialPublishScheduler }) => startSocialPublishScheduler())
  .catch((err) => console.error("[SocialFactory] failed to start scheduler:", err.message));

import("./services/xPublish.js")
  .then(({ startXPublishScheduler }) => startXPublishScheduler())
  .catch((err) => console.error("[SocialFactory] failed to start X scheduler:", err.message));

// ─── AMC renewal tasks ────────────────────────────────────────────────────────
// Internal follow-up tasks only (no emails). Idempotent per project and AMC end date, so every run is safe.
const runRenewalTasks = () => createRenewalTasks()
  .then((n) => { if (n) console.log(`[amc-renewal] created ${n} renewal task(s)`); })
  .catch((e) => console.error("[amc-renewal] check failed:", e.message));
setTimeout(runRenewalTasks, 60 * 1000);
setInterval(runRenewalTasks, 6 * 60 * 60 * 1000);
// "SLA missed" emails to the ticket owner, once per ticket per target.
setInterval(() => runSlaAlerts().catch((e) => console.error("[sla-alerts] check failed:", e.message)), 15 * 60 * 1000);

// ─── Automated Email Sequences ────────────────────────────────────────────────

// Abandoned cart: check every 30 minutes, send re-engagement email after 2h
const ABANDONED_CART_DELAY_MS = 2 * 60 * 60 * 1000;
setInterval(async () => {
  try {
    const cutoff = new Date(Date.now() - ABANDONED_CART_DELAY_MS);
    const users = await User.find({
      enrollmentFormAbandonedAt: { $lte: cutoff },
      enrollmentReminderSent: false,
      enrollmentFormData: { $ne: null },
    }).limit(50);

    for (const user of users) {
      try {
        // AI-personalized recovery email; falls back to the static template
        const aiEmail = await generateRecoveryEmail(user);
        await sendEmail({
          from: fromAddresses.sales,
          to: user.email,
          subject: aiEmail?.subject || "You left something behind — complete your enrollment",
          html: aiEmail?.html || generateAbandonedCartEmail({
            name: user.name,
            courseTitle: user.enrollmentFormData?.courseTitle,
          }),
        });
        user.enrollmentReminderSent = true;
        user.enrollmentReminderSentAt = new Date();
        await user.save();
      } catch (e) {
        console.error(`[AutoEmail] Abandoned cart send failed for ${user.email}:`, e.message);
      }
    }
    if (users.length > 0) console.log(`[AutoEmail] Sent ${users.length} abandoned cart emails`);
  } catch (e) {
    console.error('[AutoEmail] Abandoned cart check error:', e.message);
  }
}, 30 * 60 * 1000);

// Post-enrollment Day 3 + Day 7 sequences: check every hour
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
setInterval(async () => {
  try {
    const now = Date.now();
    const day3Cutoff = new Date(now - THREE_DAYS_MS);
    const day7Cutoff = new Date(now - SEVEN_DAYS_MS);

    // Day 3 emails
    const day3Users = await User.find({
      enrolledAt: { $lte: day3Cutoff },
      day3EmailSent: false,
    }).limit(50);

    for (const user of day3Users) {
      try {
        await sendEmail({
          from: fromAddresses.connect,
          to: user.email,
          subject: "3 days in — tips to get the most from your training",
          html: generateDay3Email({ name: user.name, courseTitle: user.enrollmentFormData?.courseTitle }),
        });
        user.day3EmailSent = true;
        await user.save();
      } catch (e) {
        console.error(`[AutoEmail] Day 3 send failed for ${user.email}:`, e.message);
      }
    }

    // Day 7 emails
    const day7Users = await User.find({
      enrolledAt: { $lte: day7Cutoff },
      day7EmailSent: false,
    }).limit(50);

    for (const user of day7Users) {
      try {
        await sendEmail({
          from: fromAddresses.connect,
          to: user.email,
          subject: "One week in — you're doing great",
          html: generateDay7Email({ name: user.name, courseTitle: user.enrollmentFormData?.courseTitle }),
        });
        user.day7EmailSent = true;
        await user.save();
      } catch (e) {
        console.error(`[AutoEmail] Day 7 send failed for ${user.email}:`, e.message);
      }
    }

    const total = day3Users.length + day7Users.length;
    if (total > 0) console.log(`[AutoEmail] Post-enrollment: ${day3Users.length} day-3, ${day7Users.length} day-7 emails sent`);
  } catch (e) {
    console.error('[AutoEmail] Post-enrollment check error:', e.message);
  }
}, 60 * 60 * 1000);

// At-risk learner scan: run once daily (every 24h)
const DAILY_MS = 24 * 60 * 60 * 1000;
setInterval(async () => {
  try {
    const result = await runAtRiskScan();
    console.log(`[AtRisk] Scan complete — processed: ${result.processed}, nudged: ${result.nudged}`);
  } catch (e) {
    console.error('[AtRisk] Scan error:', e.message);
  }
}, DAILY_MS);

// Campaign Opportunity Engine scan is scheduled via Bull
// (services/emailMarketing/campaignOpportunityQueue.js, daily at 6am) rather
// than setInterval, so it isn't duplicated here.

// ─── Global Error Handler ──────────────────────────────────────────────────────
// Safety net for any route/middleware that throws without its own try/catch —
// never leak stack traces to the client.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status === 403 && (err.message === "Origin required in production" || err.message === "Not allowed by CORS")) {
    // Already logged with request context in corsOptionsDelegate — avoid a
    // second, less useful "Unhandled error" stack-trace log for the same event.
    return res.status(403).json({ success: false, message: 'Not allowed by CORS' });
  }
  logger.error('Unhandled error:', err);
  res.status(500).json({ success: false, message: 'Server error' });
});

// ─── Server Startup ────────────────────────────────────────────────────────────

// Express 4 doesn't catch rejected promises from async handlers; without this,
// one stray rejection crashes the whole API on Node 15+.
process.on("unhandledRejection", (reason) => {
  logger.error(`Unhandled promise rejection: ${reason?.stack || reason}`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  logger.info(`Server is running on port ${PORT}`);
});