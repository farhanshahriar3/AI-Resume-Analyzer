import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import { PDFParse } from "pdf-parse";
import { AnalyzeResumeBody, AnalyzeResumeResponse } from "@workspace/api-zod";

const router: IRouter = Router();

type Analysis = {
  score: number;
  role: string;
  strengths: string[];
  missingSkills: string[];
  suggestions: string[];
  atsFeedback: string[];
  recommendation: string;
};

const GEMINI_DEFAULT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite",
  "gemini-flash-latest",
];
const GEMINI_BASE_URL = (process.env.GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");

function getGeminiModelCandidates(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  return Array.from(new Set(configured ? [configured, ...GEMINI_DEFAULT_MODELS] : GEMINI_DEFAULT_MODELS));
}
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const AiAnalysisSchema = AnalyzeResumeResponse.omit({ emailSent: true, role: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});
class AiProviderError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AiProviderError";
    this.status = status;
  }
}

class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

function isZodError(error: unknown): error is { issues: Array<{ message: string; path: Array<string | number> }> } {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "ZodError" &&
    "issues" in error &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}

function normalizeResumeText(raw: string): string {
  return raw.replace(/\u0000/g, " ").replace(/\s+/g, " ").trim();
}

function runSingleUpload(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    upload.single("file")(req, res, (err: unknown) => {
      if (!err) {
        resolve();
        return;
      }
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        reject(new BadRequestError("That file is over 10 MB. Try a smaller PDF."));
        return;
      }
      reject(err instanceof Error ? new BadRequestError(err.message) : new BadRequestError("File upload failed."));
    });
  });
}

function isPdfUpload(file: Express.Multer.File): boolean {
  const hasPdfHeader = file.buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  const hasPdfExtension = file.originalname.toLowerCase().endsWith(".pdf");
  const hasPdfMime = file.mimetype === "application/pdf" || file.mimetype === "application/x-pdf";
  return hasPdfHeader || hasPdfExtension || hasPdfMime;
}

async function extractPdfText(buffer: Buffer): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText({ pageJoiner: "" });
    return {
      text: normalizeResumeText(result.text || ""),
      pages: result.total ?? 0,
    };
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

function getRole(role?: string, customRole?: string) {
  if (role === "other" || role === "Other / custom") return customRole?.trim() || "the target role";
  return role?.trim() || "the best-fit role based on the resume";
}

function buildAnalysisPrompt(resumeText: string, targetRole: string): string {
  return `Evaluate this resume for ${targetRole}. If the role is not explicit, infer the strongest target role from the resume and use that understanding. Assess evidence, impact, clarity, structure, keyword alignment, ATS compatibility, relevant skills, measurable achievements, and actionable improvements. Distinguish explicitly present skills from missing skills. Resume text:\n\n${resumeText.slice(0, 60000)}`;
}

async function readProviderErrorMessage(response: globalThis.Response): Promise<string | undefined> {
  try {
    const data = (await response.json()) as { error?: { message?: string } | string };
    if (typeof data?.error === "string") return data.error;
    if (data?.error && typeof data.error === "object" && typeof data.error.message === "string") {
      return data.error.message;
    }
  } catch {
    // Ignore non-JSON error bodies
  }
  return undefined;
}

function validateAiAnalysis(rawJsonText: string, providerName: string) {
  try {
    const parsed = JSON.parse(rawJsonText) as Record<string, unknown>;
    if (typeof parsed.score === "number" && Number.isFinite(parsed.score)) {
      parsed.score = Math.round(Math.max(0, Math.min(100, parsed.score)));
    }
    return AiAnalysisSchema.parse(parsed);
  } catch {
    throw new AiProviderError(502, `${providerName} returned an invalid analysis format.`);
  }
}

async function callGeminiModel(model: string, resumeText: string, targetRole: string, apiKey: string) {
  const endpoint = `${GEMINI_BASE_URL}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const response = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: "You are an expert resume coach and ATS specialist. Be specific, honest, encouraging, and practical. Do not invent experience or skills. Return only the requested JSON object.",
        }],
      },
      contents: [{
        role: "user",
        parts: [{ text: buildAnalysisPrompt(resumeText, targetRole) }],
      }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            score: { type: "NUMBER", description: "Readiness score from 0 to 100." },
            strengths: { type: "ARRAY", items: { type: "STRING" } },
            missingSkills: { type: "ARRAY", items: { type: "STRING" } },
            suggestions: { type: "ARRAY", items: { type: "STRING" } },
            atsFeedback: { type: "ARRAY", items: { type: "STRING" } },
            recommendation: { type: "STRING" },
          },
          required: ["score", "strengths", "missingSkills", "suggestions", "atsFeedback", "recommendation"],
        },
        maxOutputTokens: 2400,
      },
    }),
  });

  if (!response.ok) {
    const detail = await readProviderErrorMessage(response);
    if (response.status === 401 || response.status === 403 || (response.status === 400 && detail?.toLowerCase().includes("api key"))) {
      throw new AiProviderError(502, "Gemini authentication failed. Check GEMINI_API_KEY on the server.");
    }
    if (response.status === 429) {
      throw new AiProviderError(503, detail || "Gemini is temporarily unavailable because its quota or rate limit was reached.");
    }
    if (response.status === 503) {
      throw new AiProviderError(503, detail || "Gemini is temporarily experiencing high demand. Please try again in a moment.");
    }
    throw new AiProviderError(502, detail || `Gemini request failed with status ${response.status}.`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = payload.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("").trim();
  if (!raw) throw new AiProviderError(502, "Gemini returned an empty analysis.");

  return validateAiAnalysis(raw, "Gemini");
}

async function analyzeWithGemini(resumeText: string, targetRole: string, apiKey: string) {
  const models = getGeminiModelCandidates();
  let lastError: unknown;

  for (const model of models) {
    try {
      return await callGeminiModel(model, resumeText, targetRole, apiKey);
    } catch (error) {
      lastError = error;
      if (error instanceof AiProviderError && error.status === 503) {
        continue;
      }
      throw error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new AiProviderError(503, "Gemini is temporarily unavailable. Please try again in a moment.");
}

async function analyzeWithOpenAI(resumeText: string, targetRole: string, apiKey: string) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "resume_analysis",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              score: { type: "number" },
              strengths: { type: "array", items: { type: "string" } },
              missingSkills: { type: "array", items: { type: "string" } },
              suggestions: { type: "array", items: { type: "string" } },
              atsFeedback: { type: "array", items: { type: "string" } },
              recommendation: { type: "string" },
            },
            required: ["score", "strengths", "missingSkills", "suggestions", "atsFeedback", "recommendation"],
          },
        },
      },
      messages: [
        {
          role: "system",
          content: "You are an expert resume coach and ATS specialist. Be specific, honest, encouraging, and practical. Do not invent experience or skills. Return only the requested JSON object.",
        },
        {
          role: "user",
          content: buildAnalysisPrompt(resumeText, targetRole),
        },
      ],
      max_tokens: 2400,
    }),
  });

  if (!response.ok) {
    const detail = await readProviderErrorMessage(response);
    if (response.status === 401 || response.status === 403) {
      throw new AiProviderError(502, "OpenAI authentication failed. Check OPENAI_API_KEY on the server.");
    }
    if (response.status === 429) {
      throw new AiProviderError(503, "OpenAI is temporarily unavailable because its API quota or rate limit was reached.");
    }
    throw new AiProviderError(502, detail || `OpenAI request failed with status ${response.status}.`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = payload.choices?.[0]?.message?.content?.trim();
  if (!raw) throw new AiProviderError(502, "OpenAI returned an empty analysis.");

  return validateAiAnalysis(raw, "OpenAI");
}

async function analyzeResumeContent(resumeText: string, targetRole: string) {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    return analyzeWithGemini(resumeText, targetRole, geminiKey);
  }

  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  if (openAiKey) {
    return analyzeWithOpenAI(resumeText, targetRole, openAiKey);
  }

  throw new AiProviderError(
    503,
    "AI analysis is not configured on the server. Set GEMINI_API_KEY (or OPENAI_API_KEY) in .env and restart the server.",
  );
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function listHtml(items: string[]) {
  return items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
}

function emailMarkup(analysis: Analysis, fileName?: string) {
  return `<!doctype html>
  <html><body style="margin:0;background:#f5f7fb;font-family:Arial,sans-serif;color:#172033">
    <div style="max-width:680px;margin:32px auto;background:#fff;border:1px solid #e3e8f1;border-radius:18px;overflow:hidden">
      <div style="padding:28px 32px;background:#172033;color:#fff">
        <div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#a6e8d4;font-weight:700">Resume Analyzer</div>
        <h1 style="margin:10px 0 4px;font-size:28px">Your resume review is ready</h1>
        <p style="margin:0;color:#c8d1df">${escapeHtml(fileName || "Uploaded resume")} · ${escapeHtml(analysis.role)}</p>
      </div>
      <div style="padding:32px">
        <div style="display:inline-block;padding:18px 22px;border-radius:14px;background:#e7f8f1;margin-bottom:22px">
          <div style="font-size:12px;text-transform:uppercase;letter-spacing:.1em;color:#287b63;font-weight:700">Resume score</div>
          <div style="font-size:46px;font-weight:800;color:#172033">${analysis.score}<span style="font-size:18px;color:#718096"> / 100</span></div>
        </div>
        <h2>What is working</h2><ul>${listHtml(analysis.strengths)}</ul>
        <h2>What to strengthen</h2><ul>${listHtml(analysis.missingSkills)}</ul>
        <h2>ATS-friendly feedback</h2><ul>${listHtml(analysis.atsFeedback)}</ul>
        <h2>Actionable improvements</h2><ul>${listHtml(analysis.suggestions)}</ul>
        <h2>Final recommendation</h2><p>${escapeHtml(analysis.recommendation)}</p>
        <p style="margin-top:28px;color:#718096;font-size:12px">Generated by Resume Analyzer. Use this as coaching guidance, not as a hiring decision.</p>
      </div>
    </div>
  </body></html>`;
}

async function sendAppsScriptReport(to: string, analysis: Analysis, fileName?: string): Promise<boolean> {
  const scriptUrl = process.env.GAS_EMAIL_WEB_APP_URL?.trim();
  const sharedSecret = process.env.GAS_EMAIL_SHARED_SECRET?.trim();

  if (!scriptUrl) {
    throw new Error("GAS_EMAIL_WEB_APP_URL is missing from the backend .env file.");
  }

  if (!sharedSecret) {
    throw new Error("GAS_EMAIL_SHARED_SECRET is missing from the backend .env file.");
  }

  if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(?:\?.*)?$/.test(scriptUrl)) {
    throw new Error("GAS_EMAIL_WEB_APP_URL must be the deployed Google Apps Script web app URL ending in /exec.");
  }

  const subject = `Your Resume Analyzer report · ${analysis.score}/100`;

  const textBody = [
    "Your resume review is ready",
    `File: ${fileName || "Uploaded resume"}`,
    `Target role: ${analysis.role}`,
    `Resume score: ${analysis.score}/100`,
    "",
    "What is working:",
    ...analysis.strengths.map((item) => `- ${item}`),
    "",
    "What to strengthen:",
    ...analysis.missingSkills.map((item) => `- ${item}`),
    "",
    "ATS-friendly feedback:",
    ...analysis.atsFeedback.map((item) => `- ${item}`),
    "",
    "Actionable improvements:",
    ...analysis.suggestions.map((item) => `- ${item}`),
    "",
    "Final recommendation:",
    analysis.recommendation,
    "",
    "Generated by Resume Analyzer. Use this as coaching guidance, not as a hiring decision.",
  ].join("\n");

  let response: globalThis.Response;

  try {
    response = await fetch(scriptUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
      },
      body: JSON.stringify({
        secret: sharedSecret,
        to,
        subject,
        text: textBody,
        html: emailMarkup(analysis, fileName),
      }),
      redirect: "follow",
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Unknown network error";
    throw new Error(`Could not reach the Google Apps Script email service: ${detail}`);
  }

  if (!response.ok) {
    throw new Error(`Google Apps Script returned HTTP ${response.status}. Check the web app deployment and access settings.`);
  }

  let result: { ok?: boolean; error?: string; message?: string };

  try {
    result = await response.json() as { ok?: boolean; error?: string; message?: string };
  } catch {
    throw new Error("Google Apps Script did not return JSON. Check that the deployed web app URL is correct and publicly accessible.");
  }

  if (result.ok !== true) {
    throw new Error(result.error || "Google Apps Script could not confirm that Gmail accepted the report.");
  }

  return true;
}
router.post("/resume/extract", async (req, res) => {
  try {
    await runSingleUpload(req, res);
    if (!req.file) {
      res.status(400).json({ error: "Please attach a PDF resume file." });
      return;
    }
    if (!isPdfUpload(req.file)) {
      res.status(400).json({ error: "Please choose a PDF resume." });
      return;
    }
    const { text, pages } = await extractPdfText(req.file.buffer);
    if (!text) {
      res.status(422).json({
        error: "We could not find enough readable text in this PDF. Try an exported, text-based resume.",
      });
      return;
    }
    res.json({ text, pages, fileName: req.file.originalname });
  } catch (error) {
    const safeMessage = error instanceof Error ? error.message : "We could not read that PDF. Please try another file.";
    req.log.error({ message: safeMessage }, "PDF extraction failed");
    const status = error instanceof BadRequestError ? 400 : 422;
    res.status(status).json({ error: safeMessage });
  }
});

router.post("/resume/analyze", async (req, res) => {
  try {
    let rawInput: Record<string, unknown> = (req.body ?? {}) as Record<string, unknown>;

    if (req.is("multipart/form-data")) {
      await runSingleUpload(req, res);
      rawInput = { ...((req.body ?? {}) as Record<string, unknown>) };
      if (req.file) {
        if (!isPdfUpload(req.file)) {
          throw new BadRequestError("Please choose a PDF resume.");
        }
        const extracted = await extractPdfText(req.file.buffer);
        if (!rawInput.resumeText && extracted.text) {
          rawInput.resumeText = extracted.text;
        }
        if (!rawInput.fileName) {
          rawInput.fileName = req.file.originalname;
        }
      }
    }

    const input = AnalyzeResumeBody.parse(rawInput);
    const targetRole = getRole(input.role, input.customRole);
    const parsed = await analyzeResumeContent(input.resumeText, targetRole);
    const analysis: Analysis = {
      score: parsed.score,
      role: targetRole,
      strengths: parsed.strengths,
      missingSkills: parsed.missingSkills,
      suggestions: parsed.suggestions,
      atsFeedback: parsed.atsFeedback,
      recommendation: parsed.recommendation,
    };
    const validated = AnalyzeResumeResponse.parse({ ...analysis, emailSent: false });

    let emailSent = false;
    try {
      emailSent = await sendAppsScriptReport(input.email, analysis, input.fileName);
    } catch (emailError) {
      const emailMessage = emailError instanceof Error ? emailError.message : "Email delivery failed.";
      req.log.warn({ message: emailMessage }, "Email report delivery failed; returning analysis without email");
    }

    res.json({ ...validated, emailSent });
  } catch (error) {
    if (error instanceof BadRequestError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (isZodError(error)) {
      const details = error.issues
        .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
        .join("; ");
      res.status(400).json({ error: details || "Invalid resume analysis input." });
      return;
    }
    const safeMessage = error instanceof Error ? error.message : "Unable to analyze the resume.";
    req.log.error({ message: safeMessage }, "Resume analysis failed");
    if (error instanceof AiProviderError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    const status = safeMessage.includes("Invalid") || safeMessage.includes("Expected") ? 400 : 500;
    res.status(status).json({ error: safeMessage });
  }
});

export default router;
