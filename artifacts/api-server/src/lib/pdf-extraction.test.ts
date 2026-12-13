import assert from "node:assert/strict";
import test from "node:test";
import { isReadableResumeText } from "./analysis";
import { extractPdfText } from "./pdf-extraction";

function createTextPdf(pageTexts: string[]): Buffer {
  const pageObjectIds = pageTexts.map((_, index) => 4 + index * 2);
  const objects = new Map<number, string>();
  objects.set(1, "<< /Type /Catalog /Pages 2 0 R >>");
  objects.set(
    2,
    `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageTexts.length} >>`,
  );
  objects.set(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  pageTexts.forEach((text, index) => {
    const pageId = pageObjectIds[index];
    const contentId = pageId + 1;
    const escapedText = text
      .replaceAll("\\", "\\\\")
      .replaceAll("(", "\\(")
      .replaceAll(")", "\\)");
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${escapedText}) Tj ET` : "";
    objects.set(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    objects.set(
      contentId,
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    );
  });

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let id = 1; id <= objects.size; id += 1) {
    const object = objects.get(id);
    if (!object) throw new Error(`Missing PDF test object ${id}.`);
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${id} 0 obj\n${object}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

test("extracts selectable text from every page of a multi-page PDF", async () => {
  const result = await extractPdfText(
    createTextPdf([
      "Experience: Built reliable backend services for customer accounts.",
      "Education: Completed a software engineering degree with honors.",
    ]),
  );

  assert.equal(result.pages, 2);
  assert.match(result.text, /reliable backend services/);
  assert.match(result.text, /software engineering degree/);
  assert.ok(isReadableResumeText(result.text));
});

test("treats empty, scanned-like, and very short PDF text as unusable", async () => {
  const imageOnly = await extractPdfText(createTextPdf([""]));
  assert.equal(imageOnly.pages, 1);
  assert.equal(imageOnly.text, "");
  assert.equal(isReadableResumeText(imageOnly.text), false);

  const shortText = await extractPdfText(createTextPdf(["Tiny PDF text."]));
  assert.equal(isReadableResumeText(shortText.text), false);
  assert.equal(isReadableResumeText(""), false);
  assert.equal(isReadableResumeText("Short readable-looking content."), false);
});
