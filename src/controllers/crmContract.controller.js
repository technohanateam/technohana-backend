import path from "path";
import CRMContract, { CONTRACT_TYPES, CONTRACT_STATUSES } from "../models/crm/crmContract.model.js";
import CRMDeal from "../models/crm/crmDeal.model.js";
import CRMProject from "../models/crm/crmProject.model.js";
import CRMActivity from "../models/crm/crmActivity.model.js";
import cloudinary from "../config/cloudinary.js";
import { isValidId, ownerFilter, dealOwnerFilter, sendCrmError } from "../utils/crmQuery.js";

const FOLDER = "technohana/crm-contracts/";
const notFound = (res) => res.status(404).json({ success: false, message: "Contract not found" });
const scope = (req, id) => (isValidId(String(id)) ? { _id: id, isDeleted: false, ...ownerFilter(req) } : null);

const log = (contract, type, title, body, performedBy) =>
  CRMActivity.create({ type, title, body, relatedToType: "contract", relatedToId: contract._id, performedBy })
    .catch((e) => console.error("Activity log failed:", e.message));
const logDeal = (contract, title, body, performedBy) =>
  CRMActivity.create({ type: "note", title, body, relatedToType: "deal", relatedToId: contract.deal, performedBy, metadata: { contractId: contract._id } })
    .catch((e) => console.error("Activity log failed:", e.message));

const storageReady = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

// Allowed moves. Signing needs at least one version on file; a signed contract is final (superseded by a change request).
const TRANSITIONS = {
  draft: ["sent", "signed"],
  sent: ["signed", "rejected", "draft"],
  rejected: ["draft", "sent"],
  signed: ["superseded"],
  superseded: [],
};

export const getContracts = async (req, res) => {
  try {
    const filter = { isDeleted: false, ...ownerFilter(req) };
    if (req.query.deal) { if (!isValidId(req.query.deal)) return res.status(400).json({ success: false, message: "Invalid deal" }); filter.deal = req.query.deal; }
    if (req.query.project) { if (!isValidId(req.query.project)) return res.status(400).json({ success: false, message: "Invalid project" }); filter.project = req.query.project; }
    const data = await CRMContract.find(filter).sort({ createdAt: -1 }).limit(100).populate("deal", "title").lean();
    // Never expose storage ids or raw links in a list; the file endpoint hands out short-lived URLs.
    res.json({ success: true, data: data.map((c) => ({ ...c, versions: c.versions.map(({ publicId, url, ...v }) => ({ ...v, hasFile: !!(publicId || url), external: !!url })) })) });
  } catch (err) {
    sendCrmError(res, err, "Failed to fetch contracts");
  }
};

export const createContract = async (req, res) => {
  try {
    const { deal: dealId, type = "sow" } = req.body;
    const title = typeof req.body.title === "string" ? req.body.title.trim().slice(0, 200) : "";
    if (!isValidId(String(dealId))) return res.status(400).json({ success: false, message: "deal is required" });
    if (!title) return res.status(400).json({ success: false, message: "Title is required" });
    if (!CONTRACT_TYPES.includes(type)) return res.status(400).json({ success: false, message: "Invalid contract type" });
    const deal = await CRMDeal.findOne({ _id: dealId, isDeleted: false, ...(await dealOwnerFilter(req)) }).lean();
    if (!deal) return res.status(404).json({ success: false, message: "Deal not found" });
    let valueChange;
    if (req.body.valueChange !== undefined && req.body.valueChange !== "") {
      valueChange = Number(req.body.valueChange);
      if (!Number.isFinite(valueChange)) return res.status(400).json({ success: false, message: "Invalid value change" });
    }
    const project = await CRMProject.findOne({ deal: deal._id, isDeleted: false }).select("_id").lean();
    const contract = await CRMContract.create({
      title, type, deal: deal._id, project: project?._id, company: deal.company, assignedTo: deal.assignedTo,
      currency: deal.currency, valueChange, notes: String(req.body.notes ?? "").slice(0, 2000), createdBy: req.admin._id,
    });
    await log(contract, "created", "Contract created", `${title} (${type.replace("_", " ")})`, req.admin._id);
    res.status(201).json({ success: true, data: contract, message: "Contract created" });
  } catch (err) {
    sendCrmError(res, err, "Failed to create contract");
  }
};

// POST /contracts/:id/versions — multipart `file`, or JSON/form `url` for a document kept elsewhere.
export const addContractVersion = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const contract = q && await CRMContract.findOne(q);
    if (!contract) return notFound(res);
    if (contract.status === "signed") return res.status(409).json({ success: false, message: "This contract is signed. Create a change request for further changes." });
    if (contract.status === "superseded") return res.status(409).json({ success: false, message: "This contract was superseded" });

    const note = String(req.body.note ?? "").trim().slice(0, 500);
    const version = { version: contract.currentVersion + 1, note, uploadedBy: req.admin._id };

    if (req.file) {
      if (!storageReady()) return res.status(503).json({ success: false, message: "File storage isn't configured on the server. Paste a link to the document instead." });
      const safe = path.basename(req.file.originalname).replace(/[^\w.\-]+/g, "_").slice(0, 80);
      const uploaded = await new Promise((resolve, reject) => {
        cloudinary.uploader.upload_stream(
          { resource_type: "raw", type: "private", folder: FOLDER.slice(0, -1), public_id: `${Date.now()}-${safe}` },
          (err, result) => (err ? reject(err) : resolve(result)),
        ).end(req.file.buffer);
      });
      Object.assign(version, { publicId: uploaded.public_id, fileName: req.file.originalname.slice(0, 200), size: req.file.size, mimeType: req.file.mimetype });
    } else if (req.body.url) {
      let parsed;
      try { parsed = new URL(String(req.body.url)); } catch { parsed = null; }
      if (!parsed || !["https:", "http:"].includes(parsed.protocol)) return res.status(400).json({ success: false, message: "Link must be an http(s) URL" });
      Object.assign(version, { url: parsed.toString(), fileName: String(req.body.fileName ?? parsed.hostname).slice(0, 200) });
    } else {
      return res.status(400).json({ success: false, message: "Attach a file or paste a link" });
    }

    contract.versions.push(version);
    contract.currentVersion = version.version;
    // New wording after it was sent or turned down means it needs sending again.
    if (["sent", "rejected"].includes(contract.status)) { contract.status = "draft"; contract.sentAt = undefined; }
    await contract.save();
    await log(contract, "file_upload", `Version ${version.version} added`, note || version.fileName, req.admin._id);
    res.status(201).json({ success: true, data: contract, message: `Version ${version.version} added` });
  } catch (err) {
    sendCrmError(res, err, "Failed to add the version");
  }
};

export const setContractStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!CONTRACT_STATUSES.includes(status)) return res.status(400).json({ success: false, message: "Invalid status" });
    const q = scope(req, req.params.id);
    const contract = q && await CRMContract.findOne(q);
    if (!contract) return notFound(res);
    if (!TRANSITIONS[contract.status].includes(status)) {
      return res.status(409).json({ success: false, message: `A ${contract.status} contract can't become ${status}` });
    }
    if (["sent", "signed"].includes(status) && contract.currentVersion < 1) {
      return res.status(400).json({ success: false, message: "Add a document version first" });
    }
    const prev = contract.status;
    contract.status = status;
    if (status === "sent") contract.sentAt = new Date();
    if (status === "signed") { contract.signedAt = new Date(); contract.signedVersion = contract.currentVersion; }
    await contract.save();
    await log(contract, "status_change", `Contract ${status}`, `${prev} → ${status}`, req.admin._id);
    if (status === "signed") await logDeal(contract, "Contract signed", `${contract.title} (v${contract.signedVersion}) was signed`, req.admin._id);
    res.json({ success: true, data: contract, message: `Contract marked ${status}` });
  } catch (err) {
    sendCrmError(res, err, "Failed to update the contract");
  }
};

// GET /contracts/:id/versions/:v/file → { url }. A browser tab can't send the bearer token, so the client fetches this
// and then opens the short-lived URL.
export const getContractVersionFile = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const contract = q && await CRMContract.findOne(q).lean();
    if (!contract) return notFound(res);
    const v = contract.versions.find((x) => x.version === Number(req.params.v));
    if (!v || !(v.url || v.publicId)) return res.status(404).json({ success: false, message: "File not found" });
    if (v.url) return res.json({ success: true, data: { url: v.url, external: true } });
    if (!v.publicId.startsWith(FOLDER) || v.publicId.includes("..")) return res.status(400).json({ success: false, message: "Invalid file" });
    const url = cloudinary.utils.private_download_url(v.publicId, null, {
      resource_type: "raw", type: "private", attachment: true, expires_at: Math.floor(Date.now() / 1000) + 300,
    });
    res.json({ success: true, data: { url, external: false } });
  } catch (err) {
    sendCrmError(res, err, "Failed to prepare the download");
  }
};

export const deleteContract = async (req, res) => {
  try {
    const q = scope(req, req.params.id);
    const contract = q && await CRMContract.findOne(q);
    if (!contract) return notFound(res);
    contract.isDeleted = true;
    await contract.save();
    res.json({ success: true, message: "Contract deleted" });
  } catch (err) {
    sendCrmError(res, err, "Failed to delete the contract");
  }
};
