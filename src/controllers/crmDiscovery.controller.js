import crypto from "crypto";
import CRMLead from "../models/crm/crmLead.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import CRMService from "../models/crm/crmService.model.js";
import { leadScope, sendCrmError, isValidId } from "../utils/crmQuery.js";
import { deliverCrmEmail } from "./crmActivity.controller.js";

const crmUrl = () => (process.env.CRM_FRONTEND_URL || "https://crm.technohana.in").replace(/\/$/, "");
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "there";
const txt = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// Stages before the client has said what they need; submitting the form moves the lead on from these.
const BEFORE_REQUIREMENTS = ["new", "contacted", "discovery"];

// POST /leads/:id/discovery-link: gives the lead a personal requirements form link. With `send: true`
// it is emailed; otherwise it is only returned for the rep to paste into WhatsApp.
export const createDiscoveryLink = async (req, res) => {
  try {
    const scope = leadScope(req, req.params.id);
    const lead = scope && await CRMLead.findOne(scope).select("name email tags publicToken").populate("tags", "name").lean();
    if (!lead) return res.status(404).json({ success: false, message: "Lead not found" });

    let token = lead.publicToken;
    if (!token) {
      token = crypto.randomBytes(18).toString("base64url");
      const set = await CRMLead.updateOne({ _id: lead._id, publicToken: null }, { $set: { publicToken: token } });
      if (!set.modifiedCount) token = (await CRMLead.findById(lead._id).select("publicToken").lean())?.publicToken || token;
    }
    const link = `${crmUrl()}/discovery/${token}`;

    if (req.body.send !== true) return res.json({ success: true, data: { link, emailed: false }, message: "Discovery link ready" });

    const body = [
      `Hi ${firstName(lead.name)},`,
      "To prepare an accurate estimate, could you spend a few minutes telling us about your project? It covers what you want built, your timeline and budget range, and any systems we need to work with.",
      link,
      "Once we have this, we'll come back with a scoped estimate. Happy to talk it through on a call as well.",
      "Best regards,",
    ].join("\n\n");
    const out = await deliverCrmEmail(req, { record: lead, relatedToType: "lead", subject: "A few questions about your project", body });
    if (out.status >= 400) return res.status(out.status).json(out.json);
    res.json({ success: true, data: { link, emailed: true }, message: out.json.message });
  } catch (err) {
    sendCrmError(res, err, "Failed to prepare the discovery link");
  }
};

const findByToken = (token) =>
  typeof token === "string" && token.length >= 10 && token.length <= 100
    ? CRMLead.findOne({ publicToken: token, isDeleted: false })
    : null;

// GET /api/crm-public/discovery/:token: only what the form needs, nothing else about the lead.
export const getDiscoveryForm = async (req, res) => {
  try {
    const q = findByToken(req.params.token);
    const lead = q && await q.select("name company discoveryData").lean();
    if (!lead) return res.status(404).json({ success: false, message: "This link is no longer valid" });
    const services = await CRMService.find({ isActive: true }).select("name category").sort({ category: 1, name: 1 }).lean();
    res.json({
      success: true,
      data: { firstName: firstName(lead.name), company: lead.company || "", alreadySubmitted: !!lead.discoveryData?.submittedAt, services },
    });
  } catch (err) {
    sendCrmError(res, err, "Failed to load the form");
  }
};

// POST /api/crm-public/discovery/:token
export const submitDiscoveryForm = async (req, res) => {
  try {
    const q = findByToken(req.params.token);
    const lead = q && await q;
    if (!lead) return res.status(404).json({ success: false, message: "This link is no longer valid" });

    const b = req.body || {};
    const description = txt(b.description, 4000);
    if (description.length < 10) return res.status(400).json({ success: false, message: "Please describe what you need in a sentence or two" });

    const ids = (Array.isArray(b.services) ? b.services : []).filter((id) => isValidId(String(id))).slice(0, 20);
    const validIds = ids.length ? (await CRMService.find({ _id: { $in: ids } }).select("_id").lean()).map((s) => s._id) : [];
    const techStack = [...new Set((Array.isArray(b.techStack) ? b.techStack : String(b.techStack || "").split(","))
      .map((t) => txt(String(t), 40)).filter(Boolean))].slice(0, 30);
    const budget = Number(b.budget);
    const engagementType = ["project", "retainer", "consulting", "unsure"].includes(b.engagementType) ? b.engagementType : undefined;

    const answers = {
      description,
      existingSystems: txt(b.existingSystems, 2000),
      deadline: txt(b.deadline, 200),
      submittedAt: new Date(),
    };
    lead.discoveryData = answers;
    if (validIds.length) lead.serviceInterests = validIds;
    if (techStack.length) lead.techStack = techStack;
    if (engagementType) lead.engagementType = engagementType;
    if (answers.deadline) lead.timeline = answers.deadline;
    if (txt(b.decisionMaker, 200)) lead.decisionMaker = txt(b.decisionMaker, 200);
    if (txt(b.projectType, 200)) lead.projectType = txt(b.projectType, 200);
    if (Number.isFinite(budget) && budget > 0) lead.budget = budget;
    const prev = lead.status;
    const advance = BEFORE_REQUIREMENTS.includes(prev);
    if (advance) lead.status = "needs_analysis";
    await lead.save();

    await CRMActivity.create({
      type: "form_submitted", title: "Completed project discovery form",
      body: description.slice(0, 300), relatedToType: "lead", relatedToId: lead._id, metadata: { form: "discovery" },
    });
    if (advance) {
      await CRMActivity.create({
        type: "status_change", title: "Status changed", body: `Status changed from ${prev} to needs_analysis (lead completed discovery form)`,
        relatedToType: "lead", relatedToId: lead._id, metadata: { from: prev, to: "needs_analysis" },
      });
    }
    res.json({ success: true, message: "Thank you. We'll be in touch shortly with next steps." });
  } catch (err) {
    sendCrmError(res, err, "Failed to submit the form");
  }
};
