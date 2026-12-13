import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { analyzeResumeBodyJobDescriptionMax } from "@workspace/api-zod";
import {
  isReadableResumeText,
  GeminiProviderError,
  MAX_ANALYSIS_RESUME_CHARS,
  normalizeResumeText,
  truncateAtTextBoundary,
} from "./analysis";
import { extractPdfText } from "./pdf-extraction";

function getProjectRoot(): string {
  return resolve(process.cwd(), "..");
}

function loadLocalGeminiSettings(): void {
  const envFile = resolve(getProjectRoot(), ".env");
  if (!existsSync(envFile)) return;

  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match =
      /^\s*(GEMINI_API_KEY|GEMINI_MODEL|GEMINI_API_BASE_URL)\s*=\s*(.*?)\s*$/.exec(
        line,
      );
    if (!match || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
}

function evidenceSummary(
  diagnostics:
    | Array<{
        fieldPath: string;
        category: string;
        likelyCause?: string;
        excerpt?: string;
        sourceContext?: string;
      }>
    | undefined,
  includeSensitive: boolean,
) {
  return (diagnostics ?? []).map((item) => ({
    fieldPath: item.fieldPath,
    category: item.category,
    likelyCause: item.likelyCause,
    ...(includeSensitive
      ? {
          excerpt: item.excerpt,
          sourceContext: item.sourceContext,
        }
      : {}),
  }));
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Run this diagnostic only in a local development environment.",
    );
  }
  process.env.NODE_ENV ??= "development";
  loadLocalGeminiSettings();
  const projectRoot = getProjectRoot();

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not set in the process environment or local .env file.",
    );
  }
  const includeSensitive = process.env.GEMINI_EVIDENCE_DIAGNOSTICS === "true";
  if (includeSensitive) {
    console.warn(
      "WARNING: diagnostic excerpts/context may contain sensitive CV data; do not share this output.",
    );
  }

  const pdfArgumentIndex = process.argv.indexOf("--pdf");
  const jobDescriptionArgumentIndex = process.argv.indexOf("--job-description");
  const jobDescription =
    jobDescriptionArgumentIndex >= 0
      ? process.argv[jobDescriptionArgumentIndex + 1]?.trim()
      : undefined;
  if (jobDescriptionArgumentIndex >= 0 && !jobDescription) {
    throw new Error("Provide job-description text after --job-description.");
  }
  if (
    jobDescription &&
    jobDescription.length > analyzeResumeBodyJobDescriptionMax
  ) {
    throw new Error(
      `The job description must be ${analyzeResumeBodyJobDescriptionMax} characters or fewer.`,
    );
  }

  let resumeText: string;
  if (pdfArgumentIndex >= 0) {
    const pdfPath = process.argv[pdfArgumentIndex + 1];
    if (!pdfPath) throw new Error("Provide a PDF path after --pdf.");
    const resolvedPdfPath = isAbsolute(pdfPath)
      ? pdfPath
      : resolve(projectRoot, pdfPath);
    const extracted = await extractPdfText(readFileSync(resolvedPdfPath));
    resumeText = extracted.text;
  } else {
    resumeText = `Experience
Software Engineer | Example Systems | 2021-2025
Developed a Node.js service for customer account management.
Reduced API p95 latency from 420 ms to 180 ms through caching and database indexing.
Collaborated with product and QA teams to release monthly platform updates.
Education
Bachelor of Science in Computer Science | Example University | 2021
Skills
TypeScript, Node.js, PostgreSQL, REST APIs`;
  }

  const normalizedResume = normalizeResumeText(resumeText);
  if (!isReadableResumeText(normalizedResume)) {
    throw new Error(
      "The PDF did not contain enough readable text for an analysis request.",
    );
  }
  const preparedResume = truncateAtTextBoundary(
    normalizedResume,
    MAX_ANALYSIS_RESUME_CHARS,
  );
  const { analyzeWithGemini } = await import("../routes/resume");

  try {
    const result = await analyzeWithGemini(
      {
        analysisMode: jobDescription ? "job_match" : "role_readiness",
        resumeText: preparedResume.text,
        originalResumeText: normalizedResume,
        inputTruncated: preparedResume.truncated,
        jobDescription,
      },
      apiKey,
    );
    console.log(
      JSON.stringify(
        {
          success: true,
          finalModel: result.model,
          finalValidationPassed: true,
          analysisMode: result.analysis.analysisMode,
          keywordCount: result.analysis.keywordAnalysis.matches.length,
          verifiedJobDescriptionCitationCount:
            result.analysis.keywordAnalysis.matches.filter((match) =>
              match.evidence.some(
                (item) => item.source === "job_description",
              ),
            ).length,
          validatedEvidenceCount:
            result.analysis.evidence.length +
            result.analysis.scoreBreakdown.reduce(
              (count, dimension) => count + dimension.evidence.length,
              0,
            ),
          evidenceRepairAttempted: result.evidenceRepairAttempted,
          evidenceRetrySucceeded: result.evidenceRetrySucceeded,
          attempts: result.attempts.map((attempt) => ({
            model: attempt.model,
            modeRetry: attempt.modeRetry,
            evidenceRepairAttempted: attempt.evidenceRepairAttempted,
            evidenceRetrySucceeded: attempt.evidenceRetrySucceeded,
            providerStatus: attempt.providerStatus,
            failureCategory: attempt.failureCategory,
            rejectedEvidence: evidenceSummary(
              attempt.evidenceDiagnostics,
              includeSensitive,
            ),
          })),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    const providerError =
      error instanceof GeminiProviderError ? error : undefined;
    console.log(
      JSON.stringify(
        {
          success: false,
          finalValidationPassed: false,
          status: providerError?.status ?? null,
          model: providerError?.diagnostics?.model ?? null,
          attempts:
            providerError?.diagnostics?.attempts?.map((attempt) => ({
              model: attempt.model,
              modeRetry: attempt.modeRetry,
              evidenceRepairAttempted: attempt.evidenceRepairAttempted,
              evidenceRetrySucceeded: attempt.evidenceRetrySucceeded,
              providerStatus: attempt.providerStatus,
              failureCategory: attempt.failureCategory,
              rejectedEvidence: evidenceSummary(
                attempt.evidenceDiagnostics,
                includeSensitive,
              ),
            })) ?? [],
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "The diagnostic could not run.",
  );
  process.exitCode = 1;
});
