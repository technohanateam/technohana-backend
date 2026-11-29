import PDFDocument from "pdfkit";

const INDIGO = "#4C1D95";
const VIOLET = "#7C3AED";
const DARK = "#0f172a";
const GRAY = "#64748b";
const BORDER = "#e2e8f0";
const MARGIN = 48;
const WIDTH = 612 - MARGIN * 2;

// Built-in PDF fonts are WinAnsi only (no rupee sign), so amounts use the ISO currency code.
const clean = (v) => String(v ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
  .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF]/g, "").trim();
const money = (n, cur) => `${cur || "INR"} ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");

// Returns a Buffer with the invoice PDF.
export function generateInvoicePdf(invoice, { company = "TechnoHana", paymentUrl } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: MARGIN });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const cur = invoice.currency;

    doc.fillColor(INDIGO).font("Helvetica-Bold").fontSize(22).text("INVOICE", MARGIN, MARGIN);
    doc.fillColor(GRAY).font("Helvetica").fontSize(10).text(clean(company), MARGIN, MARGIN + 4, { width: WIDTH, align: "right" });
    doc.moveDown(1.2);

    const top = doc.y;
    doc.fillColor(DARK).font("Helvetica-Bold").fontSize(10).text(clean(`Invoice ${invoice.number}`), MARGIN, top);
    doc.font("Helvetica").fillColor(GRAY).text(`Issued: ${date(invoice.issueDate)}`, MARGIN, doc.y);
    if (invoice.dueDate) doc.text(`Due: ${date(invoice.dueDate)}`, MARGIN, doc.y);
    const bt = invoice.billTo || {};
    const billLines = [bt.name, bt.company, bt.address, bt.email, bt.gstin ? `GSTIN: ${bt.gstin}` : ""].map(clean).filter(Boolean);
    doc.fillColor(GRAY).font("Helvetica-Bold").text("Bill to", 330, top);
    doc.fillColor(DARK).font("Helvetica").text(billLines.join("\n"), 330, doc.y, { width: 217 });
    doc.y = Math.max(doc.y, top + 70) + 16;

    const colX = [MARGIN, 330, 400, 470];
    const header = doc.y;
    doc.rect(MARGIN, header - 4, WIDTH, 20).fill("#f5f3ff");
    doc.fillColor(INDIGO).font("Helvetica-Bold").fontSize(9);
    doc.text("Description", colX[0] + 6, header, { width: 270 });
    doc.text("Qty", colX[1], header, { width: 60, align: "right" });
    doc.text("Rate", colX[2], header, { width: 62, align: "right" });
    doc.text("Amount", colX[3], header, { width: 77, align: "right" });
    doc.y = header + 22;

    doc.font("Helvetica").fontSize(10).fillColor(DARK);
    for (const it of invoice.lineItems || []) {
      if (doc.y > 700) { doc.addPage(); doc.y = MARGIN; }
      const y = doc.y;
      const h = doc.heightOfString(clean(it.description), { width: 270 });
      doc.text(clean(it.description), colX[0] + 6, y, { width: 270 });
      doc.text(String(it.quantity), colX[1], y, { width: 60, align: "right" });
      doc.text(Number(it.rate).toLocaleString("en-IN", { minimumFractionDigits: 2 }), colX[2], y, { width: 62, align: "right" });
      doc.text(Number(it.amount).toLocaleString("en-IN", { minimumFractionDigits: 2 }), colX[3], y, { width: 77, align: "right" });
      doc.y = y + Math.max(h, 14) + 6;
      doc.moveTo(MARGIN, doc.y - 3).lineTo(MARGIN + WIDTH, doc.y - 3).strokeColor(BORDER).stroke();
    }

    doc.y += 8;
    const row = (label, value, bold) => {
      const y = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 12 : 10).fillColor(bold ? INDIGO : DARK);
      doc.text(label, 330, y, { width: 130 });
      doc.text(value, 400, y, { width: 147, align: "right" });
      doc.y = y + (bold ? 20 : 15);
    };
    row("Subtotal", money(invoice.subtotal, cur));
    if (invoice.taxPercent) row(`Tax (${invoice.taxPercent}%)`, money(invoice.tax, cur));
    row("Total", money(invoice.total, cur), true);
    if (invoice.status === "paid") {
      doc.fillColor("#059669").font("Helvetica-Bold").fontSize(12).text(`PAID ${date(invoice.paidAt)}`, 330, doc.y + 4, { width: 217, align: "right" });
      doc.y += 22;
    }

    if (paymentUrl && invoice.status !== "paid") {
      doc.y += 10;
      doc.fillColor(VIOLET).font("Helvetica-Bold").fontSize(10).text("Pay online", MARGIN, doc.y);
      doc.fillColor(DARK).font("Helvetica").text(clean(paymentUrl), MARGIN, doc.y, { width: WIDTH, link: paymentUrl, underline: true });
    }
    if (invoice.notes) {
      doc.y += 12;
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(9).text("Notes", MARGIN, doc.y);
      doc.fillColor(DARK).font("Helvetica").fontSize(10).text(clean(invoice.notes), MARGIN, doc.y, { width: WIDTH });
    }
    doc.end();
  });
}
