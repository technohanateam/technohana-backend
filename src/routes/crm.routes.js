import express, { Router } from "express";
import rateLimit from "express-rate-limit";
import { crmRead, crmWrite, crmDelete, crmBulk, crmImport, crmExport, crmFinance } from "../middleware/crmPermission.js";
import { uploadContractMemory } from "../middleware/upload.js";
import { crmInputGuard } from "../middleware/crmInputGuard.js";
import { crmAudit } from "../middleware/crmAudit.js";
import { getCourses, getCoursePdf, runSkillsGap, sendSkillsGapLink, draftRecommendationEmail, recommendCourse } from "../controllers/crmCourse.controller.js";

import {
  getDashboardStats, getFunnelData, getLeadSourcesBreakdown, getAnalytics, getCalendarEvents, getSearch, getNotifications, markNotificationsRead,
} from "../controllers/crmDashboard.controller.js";
import { execSummary, execTrend, execDrilldown, execSettlement, execSetCourseCost } from "../controllers/crmExec.controller.js";
import { getKpis, createKpi, updateKpi } from "../controllers/crmKpi.controller.js";
import { getAdPerformanceHandler } from "../controllers/adPerformance.controller.js";
import { getRevenueTrend, getRepStats, getConversionStats, getDailyReport, getCallSummary, getCallStats, getSourcePerformance, getDailyReportSummary, emailDailyReportToMe } from "../controllers/crmAnalytics.controller.js";
import {
  getLeads, getLead, createLead, updateLead, deleteLead,
  bulkLeadAction, mergeLead, addNote, getLeadActivities,
  getLeadExport, importLeads, aiLeadSummary, aiScoreLead, aiEmailDraft,
  draftProposal, convertLead, aiAsk, getCallQueue,
} from "../controllers/crmLead.controller.js";
import {
  getContacts, getContact, createContact, updateContact, deleteContact,
  addContactNote, getContactActivities,
} from "../controllers/crmContact.controller.js";
import {
  getCompanies, getCompany, createCompany, updateCompany, deleteCompany, addCompanyNote,
} from "../controllers/crmCompany.controller.js";
import {
  getDeals, getDeal, createDeal, updateDeal, moveDealStage, deleteDeal, addDealNote, saveDealEstimate, setEstimateStatus,
} from "../controllers/crmDeal.controller.js";
import {
  getProjects, getProject, createProject, updateProject, deleteProject, updateMilestone,
  getTimeEntries, logTime, updateTimeEntry, deleteTimeEntry, createPortalLink,
} from "../controllers/crmProject.controller.js";
import {
  getInvoices, getInvoice, getInvoicePdf, createInvoice, createMilestoneInvoice, updateInvoice,
  sendInvoice, regeneratePaymentLink, markInvoicePaidManually, voidInvoice,
} from "../controllers/crmInvoice.controller.js";
import {
  getContracts, createContract, addContractVersion, setContractStatus, getContractVersionFile, deleteContract,
} from "../controllers/crmContract.controller.js";
import {
  getTickets, getTicket, createTicket, updateTicket, addTicketComment,
} from "../controllers/crmTicket.controller.js";
import { listAmcRenewals, listCrossSell } from "../services/crmRenewals.js";
import { getItReports } from "../controllers/crmItReports.controller.js";
import { createDiscoveryLink } from "../controllers/crmDiscovery.controller.js";
import { getServices, createService, updateService, deleteService } from "../controllers/crmService.controller.js";
import {
  getPipelines, getPipeline, createPipeline, updatePipeline, deletePipeline,
} from "../controllers/crmPipeline.controller.js";
import {
  getTasks, getTask, createTask, updateTask, deleteTask, addComment, toggleChecklistItem,
} from "../controllers/crmTask.controller.js";
import {
  getActivities, logActivity, getTags, createTag, deleteTag, sendCrmEmail,
} from "../controllers/crmActivity.controller.js";
import {
  listCrmUsers, listCrmUserOptions, createCrmUser, updateCrmUser,
  resetCrmUserPassword, setCrmUserActive, deleteCrmUser,
} from "../controllers/crmUser.controller.js";
import { getZohoStatus, getZohoConnectUrl, disconnectZoho, scheduleMeeting, syncZohoMailNow } from "../controllers/crmZoho.controller.js";
import {
  getLinkedinStatus, getLinkedinConnectUrl, getLinkedinAdAccounts, selectLinkedinAdAccount, disconnectLinkedin,
} from "../controllers/crmLinkedin.controller.js";
import {
  listIgTriggers, createIgTrigger, updateIgTrigger, deleteIgTrigger, sendInstagramReply,
} from "../controllers/crmInstagram.controller.js";
import {
  getWhatsAppTemplates, getWhatsAppInbox, getLeadWhatsApp, sendLeadWhatsApp, getContactWhatsApp, sendContactWhatsApp,
  sendLeadPaymentLink, sendContactPaymentLink,
} from "../controllers/crmWhatsApp.controller.js";
import {
  getInternApplications, getInternApplication, updateInternApplication,
  updateInternApplicationStatus, deleteInternApplication, emailInternApplicant,
  getInternResumeProxy,
} from "../controllers/crmInternship.controller.js";

const router = Router();

router.use(crmInputGuard);
router.use(crmAudit);

// Each AI call costs a Claude request — cap it per CRM user, not per IP.
const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `crm-ai:${req.admin.uid}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "AI limit reached (30 per hour). Please try again later." },
});

// Outbound 1:1 email through Resend — capped per CRM user per day.
const emailLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 100,
  keyGenerator: (req) => `crm-email:${req.admin.uid}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Daily email limit reached (100). Send the rest from your mail client and log them." },
});

// WhatsApp Cloud API messages to leads/contacts — capped per CRM user per day.
const whatsappLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  max: 200,
  keyGenerator: (req) => `crm-wa:${req.admin.uid}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Daily WhatsApp limit reached (200). Contact the rest by phone or email." },
});

// Manual inbox sync hits Zoho on the rep's behalf — cap it per CRM user.
const syncLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  keyGenerator: (req) => `crm-sync:${req.admin.uid}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Syncing too often — wait a minute and try again." },
});

// ── Executive dashboard ───────────────────────────────────────────────────────
router.get("/exec/summary",   crmRead("exec"), execSummary);
router.get("/exec/trend",     crmRead("exec"), execTrend);
router.get("/exec/drilldown", crmRead("exec"), execDrilldown);
router.get("/exec/settlement", crmRead("exec"), execSettlement);
router.put("/exec/settlement/course-costs/:courseId", crmWrite("exec"), execSetCourseCost);

router.get("/kpis",      crmRead("kpi"),  getKpis);
router.post("/kpis",     crmWrite("kpi"), createKpi);
router.put("/kpis/:id",  crmWrite("kpi"), updateKpi);

// ── Dashboard ─────────────────────────────────────────────────────────────────
router.get("/dashboard/stats",   crmRead("dashboard"),  getDashboardStats);
router.get("/dashboard/funnel",  crmRead("dashboard"),  getFunnelData);
router.get("/dashboard/sources", crmRead("dashboard"),  getLeadSourcesBreakdown);
router.get("/analytics",         crmRead("dashboard"),  getAnalytics);
router.get("/calendar",          crmRead("dashboard"),  getCalendarEvents);
router.get("/search",            crmRead("dashboard"),  getSearch);
router.get("/courses/:id/pdf", crmRead("courses"), getCoursePdf);
router.get("/notifications",     crmRead("dashboard"),  getNotifications);
router.post("/notifications/read", crmRead("dashboard"), markNotificationsRead);

// ── Analytics ─────────────────────────────────────────────────────────────────
router.get("/analytics/revenue-trend", crmRead("dashboard"), getRevenueTrend);
router.get("/analytics/rep-stats",     crmRead("dashboard"), getRepStats);
router.get("/analytics/conversions",   crmRead("dashboard"), getConversionStats);
router.get("/analytics/daily-report",  crmRead("dashboard"), getDailyReport);
router.get("/analytics/call-summary",  crmRead("dashboard"), getCallSummary);
router.get("/analytics/daily-report/summary", crmRead("dashboard"), getDailyReportSummary);
router.get("/analytics/calls",         crmRead("leads"),     getCallStats);
router.get("/analytics/source-performance", crmRead("dashboard"), getSourcePerformance);
router.get("/ads/performance",         crmRead("ads"),       getAdPerformanceHandler);

// ── Instagram comment-to-DM triggers ──────────────────────────────────────────
router.get("/instagram/triggers",        crmRead("ads"),   listIgTriggers);
router.post("/instagram/triggers",       crmWrite("ads"),  createIgTrigger);
router.patch("/instagram/triggers/:id",  crmWrite("ads"),  updateIgTrigger);
router.delete("/instagram/triggers/:id", crmDelete("ads"), deleteIgTrigger);
router.post("/analytics/daily-report/email", crmWrite("users"), emailDailyReportToMe);

// ── Leads ─────────────────────────────────────────────────────────────────────
router.get("/call-queue",           crmRead("leads"),         getCallQueue);
router.get("/leads/export",         crmExport("leads"),       getLeadExport);
// The global JSON parser skips this path (see index.js) so a CSV of up to 1000 rows fits.
router.post("/leads/import",        express.json({ limit: "2mb" }), crmInputGuard, crmImport("leads"), importLeads);
router.post("/leads/bulk",          crmBulk("leads"),         bulkLeadAction);
router.get("/leads",                crmRead("leads"),         getLeads);
router.post("/leads",               crmWrite("leads"),        createLead);
router.get("/leads/:id",            crmRead("leads"),         getLead);
router.post("/leads/:id/skills-gap",                   crmWrite("leads"), aiLimiter, runSkillsGap);
router.post("/leads/:id/discovery-link",              crmWrite("leads"), emailLimiter, createDiscoveryLink);
router.post("/leads/:id/skills-gap-link",              crmWrite("leads"), emailLimiter, sendSkillsGapLink);
router.post("/leads/:id/recommend-course/draft",       crmWrite("leads"), draftRecommendationEmail);
router.post("/leads/:id/recommend-course",             crmWrite("leads"), emailLimiter, recommendCourse);
router.put("/leads/:id",            crmWrite("leads"),        updateLead);
router.delete("/leads/:id",         crmDelete("leads"),       deleteLead);
router.post("/leads/:id/merge",     crmWrite("leads"),        mergeLead);
router.post("/leads/:id/convert",   crmWrite("deals"),        convertLead);
router.post("/leads/:id/notes",     crmWrite("leads"),        addNote);
router.get("/leads/:id/activities", crmRead("leads"),         getLeadActivities);
router.post("/leads/:id/instagram-reply", crmWrite("activities"), sendInstagramReply);
router.get("/leads/:id/whatsapp",         crmRead("leads"),         getLeadWhatsApp);
router.post("/leads/:id/whatsapp",        crmWrite("activities"), whatsappLimiter, sendLeadWhatsApp);
router.post("/leads/:id/payment-link",    crmWrite("activities"), whatsappLimiter, sendLeadPaymentLink);

// ── AI on Leads ───────────────────────────────────────────────────────────────
router.get("/leads/:id/ai-summary",      crmRead("ai"),  aiLimiter, aiLeadSummary);
router.post("/leads/:id/ai-score",       crmWrite("ai"), aiLimiter, aiScoreLead);
router.post("/leads/:id/draft-proposal", crmWrite("ai"), aiLimiter, draftProposal);
router.post("/ai/email-draft",           crmWrite("ai"), aiLimiter, aiEmailDraft);
router.post("/ai/ask",                   crmWrite("ai"), aiLimiter, aiAsk);

// ── Contacts ──────────────────────────────────────────────────────────────────
router.get("/contacts",                  crmRead("contacts"),   getContacts);
router.post("/contacts",                 crmWrite("contacts"),  createContact);
router.get("/contacts/:id",              crmRead("contacts"),   getContact);
router.put("/contacts/:id",              crmWrite("contacts"),  updateContact);
router.delete("/contacts/:id",           crmDelete("contacts"), deleteContact);
router.post("/contacts/:id/notes",       crmWrite("contacts"),  addContactNote);
router.get("/contacts/:id/activities",   crmRead("contacts"),   getContactActivities);
router.get("/contacts/:id/whatsapp",     crmRead("contacts"),   getContactWhatsApp);
router.post("/contacts/:id/whatsapp",    crmWrite("activities"), whatsappLimiter, sendContactWhatsApp);
router.post("/contacts/:id/payment-link", crmWrite("activities"), whatsappLimiter, sendContactPaymentLink);

// ── Companies ─────────────────────────────────────────────────────────────────
router.get("/companies",              crmRead("companies"),   getCompanies);
router.post("/companies",             crmWrite("companies"),  createCompany);
router.get("/companies/:id",          crmRead("companies"),   getCompany);
router.put("/companies/:id",          crmWrite("companies"),  updateCompany);
router.delete("/companies/:id",       crmDelete("companies"), deleteCompany);
router.post("/companies/:id/notes",   crmWrite("companies"),  addCompanyNote);

// ── Deals ─────────────────────────────────────────────────────────────────────
router.get("/deals",                crmRead("deals"),   getDeals);
router.post("/deals",               crmWrite("deals"),  createDeal);
router.get("/deals/:id",            crmRead("deals"),   getDeal);
router.put("/deals/:id",            crmWrite("deals"),  updateDeal);
router.delete("/deals/:id",         crmDelete("deals"), deleteDeal);
router.patch("/deals/:id/stage",    crmWrite("deals"),  moveDealStage);
router.post("/deals/:id/notes",     crmWrite("deals"),  addDealNote);
router.put("/deals/:id/estimate",   crmWrite("deals"),  saveDealEstimate);
router.patch("/deals/:id/estimate/status", crmWrite("deals"), setEstimateStatus);

// ── Projects, timesheets, invoices, contracts (IT services delivery) ─────────
router.get("/projects",                         crmRead("projects"),    getProjects);
router.post("/projects",                        crmWrite("projects"),   createProject);
router.get("/projects/:id",                     crmRead("projects"),    getProject);
router.put("/projects/:id",                     crmWrite("projects"),   updateProject);
router.delete("/projects/:id",                  crmDelete("projects"),  deleteProject);
router.patch("/projects/:id/milestones/:mid",   crmWrite("projects"),   updateMilestone);
router.post("/projects/:id/milestones/:mid/invoice", crmWrite("invoices"), createMilestoneInvoice);
router.get("/projects/:id/time",                crmRead("timesheets"),  getTimeEntries);
router.post("/projects/:id/time",               crmWrite("timesheets"), logTime);
router.put("/projects/:id/time/:entryId",       crmWrite("timesheets"), updateTimeEntry);
router.delete("/projects/:id/time/:entryId",    crmWrite("timesheets"), deleteTimeEntry);

router.post("/projects/:id/portal-link",        crmWrite("projects"),   createPortalLink);

router.get("/tickets",                          crmRead("tickets"),     getTickets);
router.post("/tickets",                         crmWrite("tickets"),    createTicket);
router.get("/tickets/:id",                      crmRead("tickets"),     getTicket);
router.put("/tickets/:id",                      crmWrite("tickets"),    updateTicket);
router.post("/tickets/:id/comments",            crmWrite("tickets"),    addTicketComment);

// Renewals and cross-sell. Scoped to the caller's own projects and deals by the service helpers.
router.get("/renewals", crmRead("projects"), async (req, res) => {
  try {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 90));
    const [amc, crossSell] = await Promise.all([listAmcRenewals(req, { days }), listCrossSell(req)]);
    res.json({ success: true, data: { amc, ...crossSell } });
  } catch (err) {
    console.error("Renewals failed:", err);
    res.status(500).json({ success: false, message: "Failed to load renewals" });
  }
});
router.get("/reports/it-services",              crmRead("exec"),        getItReports);

router.get("/invoices",                         crmRead("invoices"),    getInvoices);
router.post("/invoices",                        crmWrite("invoices"),   createInvoice);
router.get("/invoices/:id",                     crmRead("invoices"),    getInvoice);
router.get("/invoices/:id/pdf",                 crmRead("invoices"),    getInvoicePdf);
router.put("/invoices/:id",                     crmWrite("invoices"),   updateInvoice);
router.post("/invoices/:id/send",               crmWrite("invoices"),   sendInvoice);
router.post("/invoices/:id/payment-link",       crmWrite("invoices"),   regeneratePaymentLink);
router.post("/invoices/:id/mark-paid",          crmFinance("invoices"), markInvoicePaidManually);
router.post("/invoices/:id/void",               crmFinance("invoices"), voidInvoice);

// Multer errors (wrong type, too big) are the client's fault, so they answer 400 instead of falling to a 500.
const contractFile = (req, res, next) => uploadContractMemory.single("file")(req, res, (err) => (
  err ? res.status(400).json({ success: false, message: err.message }) : next()
));
router.get("/contracts",                        crmRead("contracts"),   getContracts);
router.post("/contracts",                       crmWrite("contracts"),  createContract);
router.post("/contracts/:id/versions",          crmWrite("contracts"),  contractFile, addContractVersion);
router.get("/contracts/:id/versions/:v/file",   crmRead("contracts"),   getContractVersionFile);
router.patch("/contracts/:id/status",           crmWrite("contracts"),  setContractStatus);
router.delete("/contracts/:id",                 crmDelete("contracts"), deleteContract);

// ── IT services catalog ───────────────────────────────────────────────────────
router.get("/services",             crmRead("services"),   getServices);
router.post("/services",            crmWrite("services"),  createService);
router.put("/services/:id",         crmWrite("services"),  updateService);
router.delete("/services/:id",      crmDelete("services"), deleteService);

// ── Pipelines ─────────────────────────────────────────────────────────────────
router.get("/pipelines",        crmRead("pipelines"),   getPipelines);
router.post("/pipelines",       crmWrite("pipelines"),  createPipeline);
router.get("/pipelines/:id",    crmRead("pipelines"),   getPipeline);
router.put("/pipelines/:id",    crmWrite("pipelines"),  updatePipeline);
router.delete("/pipelines/:id", crmDelete("pipelines"), deletePipeline);

// ── Tasks ─────────────────────────────────────────────────────────────────────
router.get("/tasks",                         crmRead("tasks"),   getTasks);
router.post("/tasks",                        crmWrite("tasks"),  createTask);
router.get("/tasks/:id",                     crmRead("tasks"),   getTask);
router.put("/tasks/:id",                     crmWrite("tasks"),  updateTask);
router.delete("/tasks/:id",                  crmDelete("tasks"), deleteTask);
router.post("/tasks/:id/comments",           crmWrite("tasks"),  addComment);
router.patch("/tasks/:id/checklist/:itemId", crmWrite("tasks"),  toggleChecklistItem);

// ── Activities ────────────────────────────────────────────────────────────────
router.get("/activities",  crmRead("activities"),  getActivities);
router.post("/activities", crmWrite("activities"), logActivity);
router.post("/email/send", crmWrite("activities"), emailLimiter, sendCrmEmail);

// ── Zoho Mail + Meeting (per-rep connection) ─────────────────────────────────
router.get("/zoho/status", getZohoStatus);
router.get("/zoho/connect", getZohoConnectUrl);
router.delete("/zoho/connection", disconnectZoho);
router.post("/zoho/sync-now", crmRead("activities"), syncLimiter, syncZohoMailNow);

router.get("/whatsapp/templates", crmRead("activities"), getWhatsAppTemplates);
router.get("/whatsapp/inbox",     crmRead("activities"), getWhatsAppInbox);
router.get("/courses", crmRead("courses"), getCourses);
router.post("/meetings", crmWrite("activities"), scheduleMeeting);

// ── LinkedIn Ads (org-wide connection) ───────────────────────────────────────
router.get("/linkedin/status", crmRead("ads"), getLinkedinStatus);
router.get("/linkedin/connect", crmWrite("ads"), getLinkedinConnectUrl);
router.get("/linkedin/ad-accounts", crmWrite("ads"), getLinkedinAdAccounts);
router.put("/linkedin/ad-account", crmWrite("ads"), selectLinkedinAdAccount);
router.delete("/linkedin/connection", crmWrite("ads"), disconnectLinkedin);

// ── Tags ──────────────────────────────────────────────────────────────────────
router.get("/tags",        crmRead("tags"),   getTags);
router.post("/tags",       crmWrite("tags"),  createTag);
router.delete("/tags/:id", crmDelete("tags"), deleteTag);

// ── Internships (Hiring) ──────────────────────────────────────────────────────
router.get("/internships/resume-proxy", crmRead("internships"),   getInternResumeProxy);
router.get("/internships",              crmRead("internships"),   getInternApplications);
router.get("/internships/:id",          crmRead("internships"),   getInternApplication);
router.put("/internships/:id",          crmWrite("internships"),  updateInternApplication);
router.patch("/internships/:id/status", crmWrite("internships"),  updateInternApplicationStatus);
router.post("/internships/:id/email",   crmWrite("internships"),  emailInternApplicant);
router.delete("/internships/:id",       crmDelete("internships"), deleteInternApplication);

// ── Team (CRM user management — reachable by crmRole=super_admin/admin, who
// are otherwise blocked from the admin panel's own Team page) ─────────────────
router.get("/team/options",       crmRead("tasks"),   listCrmUserOptions);
router.get("/team",               crmRead("users"),   listCrmUsers);
router.post("/team",              crmWrite("users"),  createCrmUser);
router.put("/team/:id",           crmWrite("users"),  updateCrmUser);
router.patch("/team/:id/password", crmWrite("users"), resetCrmUserPassword);
router.patch("/team/:id/active",  crmWrite("users"),  setCrmUserActive);
router.delete("/team/:id",        crmDelete("users"), deleteCrmUser);

export default router;
