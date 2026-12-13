import { PDFParse } from "pdf-parse";
import { normalizeResumeText } from "./analysis";

export async function extractPdfText(
  buffer: Buffer,
): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText({ pageJoiner: "\n\n" });
    return {
      text: normalizeResumeText(result.text || ""),
      pages: result.total ?? 0,
    };
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}
