import CRMService, { SERVICE_CATEGORIES, PRICING_MODELS } from "../models/crm/crmService.model.js";
import { isValidId, pick, sendCrmError } from "../utils/crmQuery.js";

const FIELDS = ["name", "category", "description", "pricingModel", "defaultRate", "defaultHours", "currency", "isActive"];

const DEFAULT_SERVICES = [
  { name: "Business Website", category: "website", pricingModel: "fixed", defaultRate: 60000, defaultHours: 120 },
  { name: "E-commerce Website", category: "website", pricingModel: "fixed", defaultRate: 150000, defaultHours: 300 },
  { name: "Web Application", category: "web_app", pricingModel: "time_and_materials", defaultRate: 1500 },
  { name: "Mobile App (iOS + Android)", category: "mobile_app", pricingModel: "time_and_materials", defaultRate: 1800 },
  { name: "AI Agent / Chatbot", category: "ai", pricingModel: "fixed", defaultRate: 200000, defaultHours: 200 },
  { name: "Cloud & DevOps Setup", category: "cloud_devops", pricingModel: "time_and_materials", defaultRate: 2000 },
  { name: "Technology Audit / Consulting", category: "consulting", pricingModel: "time_and_materials", defaultRate: 3000 },
  { name: "Maintenance & Support Retainer", category: "support", pricingModel: "retainer", defaultRate: 25000 },
];

// Seeds only into an empty catalog, so edits or deletions made in the CRM are never undone on restart.
export async function ensureDefaultServices() {
  if (await CRMService.exists({})) return;
  await CRMService.insertMany(DEFAULT_SERVICES);
}

const clean = (body) => {
  const f = pick(body, FIELDS);
  if (f.name !== undefined) f.name = String(f.name).trim();
  if (f.category !== undefined && !SERVICE_CATEGORIES.includes(f.category)) return "Invalid category";
  if (f.pricingModel !== undefined && !PRICING_MODELS.includes(f.pricingModel)) return "Invalid pricing model";
  for (const k of ["defaultRate", "defaultHours"]) {
    if (f[k] !== undefined) {
      f[k] = Number(f[k]);
      if (!Number.isFinite(f[k]) || f[k] < 0) return `Invalid ${k}`;
    }
  }
  return f;
};

export const getServices = async (req, res) => {
  try {
    const filter = req.query.all === "true" ? {} : { isActive: true };
    const data = await CRMService.find(filter).sort({ category: 1, name: 1 }).lean();
    res.json({ success: true, data });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch services");
  }
};

export const createService = async (req, res) => {
  try {
    const f = clean(req.body);
    if (typeof f === "string") return res.status(400).json({ success: false, message: f });
    if (!f.name) return res.status(400).json({ success: false, message: "Service name is required" });
    const data = await CRMService.create({ ...f, createdBy: req.admin._id });
    res.status(201).json({ success: true, data });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: "A service with this name already exists" });
    sendCrmError(res, err, "Failed to create service");
  }
};

export const updateService = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: "Service not found" });
    const f = clean(req.body);
    if (typeof f === "string") return res.status(400).json({ success: false, message: f });
    if (f.name === "") return res.status(400).json({ success: false, message: "Service name is required" });
    const data = await CRMService.findByIdAndUpdate(req.params.id, { $set: f }, { new: true, runValidators: true });
    if (!data) return res.status(404).json({ success: false, message: "Service not found" });
    res.json({ success: true, data });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ success: false, message: "A service with this name already exists" });
    sendCrmError(res, err, "Failed to update service");
  }
};

// Deals keep a snapshot of each service they use, so removing a catalog entry is safe.
export const deleteService = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(404).json({ success: false, message: "Service not found" });
    const data = await CRMService.findByIdAndDelete(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: "Service not found" });
    res.json({ success: true, message: "Service deleted" });
  } catch (err) {
    sendCrmError(res, err, "Failed to delete service");
  }
};
