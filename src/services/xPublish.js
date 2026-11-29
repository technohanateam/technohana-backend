// Publishes an approved Social Factory post to the Technohana X account (OAuth 1.0a user context).
import crypto from "crypto";
import path from "path";
import { readFile } from "fs/promises";

export class XPublishError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const API = "https://api.x.com/2";
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif"];
const MAX_CHARS = 280;
const URL_CHARS = 23;

export const isXPublishConfigured = () =>
  Boolean(process.env.X_API_KEY && process.env.X_API_SECRET && process.env.X_ACCESS_TOKEN && process.env.X_ACCESS_SECRET);

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// Query/form params would need to be in the base string; both X calls here use JSON or multipart bodies, so only oauth_* params are signed.
function oauthHeader(method, url) {
  const params = {
    oauth_consumer_key: process.env.X_API_KEY,
    oauth_nonce: crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: process.env.X_ACCESS_TOKEN,
    oauth_version: "1.0",
  };
  const base = [
    method.toUpperCase(),
    enc(url),
    enc(Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join("&")),
  ].join("&");
  const key = `${enc(process.env.X_API_SECRET)}&${enc(process.env.X_ACCESS_SECRET)}`;
  params.oauth_signature = crypto.createHmac("sha1", key).update(base).digest("base64");
  return "OAuth " + Object.keys(params).sort().map((k) => `${enc(k)}="${enc(params[k])}"`).join(", ");
}

async function xFetch(method, url, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: oauthHeader(method, url),
      ...(body && !isForm && { "Content-Type": "application/json" }),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = json.detail || json.title || json.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new XPublishError(`X API error: ${detail}`, res.status === 401 || res.status === 403 ? 502 : res.status);
  }
  return json;
}

// Hashtags are appended only when the whole tweet still fits; links count as 23 characters on X.
export function buildTweetText(post) {
  const hashtags = (post.hashtags || []).map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ");
  const text = [post.caption, post.cta, hashtags].filter(Boolean).join("\n\n");
  return text;
}

export function weightedLength(text) {
  return text.replace(/https?:\/\/\S+/g, "x".repeat(URL_CHARS)).length;
}

const EXT_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif" };

async function uploadImage(url) {
  const src = await fetch(url);
  if (!src.ok) throw new XPublishError(`Could not download image (${src.status}): ${url}`);
  const type = (src.headers.get("content-type") || "").split(";")[0].trim();
  return uploadBytes(Buffer.from(await src.arrayBuffer()), type, url);
}

async function uploadFile(file) {
  const type = EXT_TYPES[path.extname(file).toLowerCase()];
  return uploadBytes(await readFile(file), type, file);
}

async function uploadBytes(bytes, type, label) {
  if (!IMAGE_TYPES.includes(type)) throw new XPublishError(`Image must be PNG, JPEG or GIF (got ${type || "unknown"}): ${label}`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new XPublishError(`Image is larger than 5 MB: ${label}`);

  const form = new FormData();
  form.append("media", new Blob([bytes], { type }), "card");
  form.append("media_category", "tweet_image");
  form.append("media_type", type);
  const json = await xFetch("POST", `${API}/media/upload`, form);
  const id = json.data?.id || json.media_id_string;
  if (!id) throw new XPublishError("X did not return a media id", 502);
  return String(id);
}

export async function publishXPost(post) {
  if (!isXPublishConfigured()) throw new XPublishError("X API credentials are not configured", 503);
  const text = buildTweetText(post);
  if (!text) throw new XPublishError("Post has no caption to publish");
  if (weightedLength(text) > MAX_CHARS) throw new XPublishError(`Post is over ${MAX_CHARS} characters for X (${weightedLength(text)})`);

  const urls = (post.imageUrls || []).filter((u) => typeof u === "string" && /^https:\/\//.test(u)).slice(0, MAX_IMAGES);
  const files = (post.imageFiles || []).filter((f) => typeof f === "string").slice(0, MAX_IMAGES - urls.length);
  const mediaIds = [];
  for (const url of urls) mediaIds.push(await uploadImage(url));
  for (const file of files) mediaIds.push(await uploadFile(file));

  const json = await xFetch("POST", `${API}/tweets`, {
    text,
    ...(mediaIds.length && { media: { media_ids: mediaIds } }),
  });
  const id = json.data?.id;
  if (!id) throw new XPublishError("X did not return a post id", 502);
  return id;
}

// Same claim-then-publish pattern as publishDueLinkedinPosts: atomic claim, failure drops back to APPROVED.
export async function publishDueXPosts() {
  const { default: SocialPost } = await import("../models/socialFactory/socialPost.model.js");
  for (;;) {
    const claimed = await SocialPost.findOneAndUpdate(
      { platform: "X", status: "SCHEDULED", scheduledAt: { $lte: new Date() }, publishedAt: null },
      { $set: { publishedAt: new Date() } },
      { sort: { scheduledAt: 1 }, new: true }
    );
    if (!claimed) return;
    try {
      claimed.publishedUrn = await publishXPost(claimed.post);
      claimed.publishError = null;
      claimed.status = "PUBLISHED";
    } catch (err) {
      claimed.publishError = err.message;
      claimed.publishedAt = null;
      claimed.status = "APPROVED";
      console.error("[SocialFactory] scheduled X publish failed:", err.message);
    }
    await claimed.save();
  }
}

export function startXPublishScheduler() {
  if (process.env.X_AUTOPUBLISH_ENABLED !== "true") return;
  setInterval(() => publishDueXPosts().catch((e) => console.error("[SocialFactory] X scheduler error:", e.message)), 60 * 1000);
  console.log("[SocialFactory] X auto-publish scheduler on");
}
