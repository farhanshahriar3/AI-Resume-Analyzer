import { AnalyzeResumeResponse } from "@workspace/api-zod";
import type {
  AnalysisMode,
  ResumeAnalysis,
  ScoreDimension,
} from "@workspace/api-zod";

export const MAX_ANALYSIS_RESUME_CHARS = 60_000;

export const SCORE_DIMENSION_WEIGHTS: Record<ScoreDimension, number> = {
  role_job_alignment: 25,
  relevant_skills: 20,
  achievements_impact: 20,
  experience_education_fit: 15,
  clarity_organization: 10,
  ats_readability_keyword_coverage: 10,
};

const SCORE_DIMENSIONS = Object.keys(
  SCORE_DIMENSION_WEIGHTS,
) as ScoreDimension[];
const ModelScoreBreakdownItemSchema =
  AnalyzeResumeResponse.shape.scoreBreakdown.element
    .omit({
      weight: true,
      weightedContribution: true,
    })
    .strict();
const KeywordMatchSchema =
  AnalyzeResumeResponse.shape.keywordAnalysis.shape.matches.element.strict();
const KeywordAnalysisSchema = AnalyzeResumeResponse.shape.keywordAnalysis
  .extend({ matches: KeywordMatchSchema.array() })
  .strict();

export const GeminiAnalysisSchema = AnalyzeResumeResponse.pick({
  analysisMode: true,
  targetRole: true,
  overallAssessment: true,
  evidence: true,
  strengths: true,
  missingEvidence: true,
  criticalIssues: true,
  recommendations: true,
  atsAssessment: true,
  confidence: true,
  limitations: true,
})
  .extend({
    scoreBreakdown: ModelScoreBreakdownItemSchema.array().length(
      SCORE_DIMENSIONS.length,
    ),
    keywordAnalysis: KeywordAnalysisSchema,
  })
  .strict();

export type GeminiAnalysis = {
  analysisMode: AnalysisMode;
  targetRole: string;
  overallAssessment: string;
  scoreBreakdown: Array<
    Omit<
      ResumeAnalysis["scoreBreakdown"][number],
      "weight" | "weightedContribution"
    >
  >;
  evidence: ResumeAnalysis["evidence"];
  strengths: string[];
  missingEvidence: string[];
  criticalIssues: string[];
  recommendations: ResumeAnalysis["recommendations"];
  atsAssessment: ResumeAnalysis["atsAssessment"];
  keywordAnalysis: ResumeAnalysis["keywordAnalysis"];
  confidence: ResumeAnalysis["confidence"];
  limitations: string[];
};

export class AnalysisOutputError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_output"
      | "mode_mismatch"
      | "keyword_contract"
      | "evidence_unverified" = "invalid_output",
    readonly evidenceDiagnostics?: EvidenceDiagnostic[],
  ) {
    super(message);
    this.name = "AnalysisOutputError";
  }
}

export class AnalysisInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnalysisInputError";
  }
}

export class GeminiProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly modeMismatch = false,
    readonly diagnostics?: {
      model?: string;
      evidenceDiagnostics?: EvidenceDiagnostic[];
      evidenceRepairAttempted?: boolean;
      tryNextModel?: boolean;
      attempts?: GeminiAttemptDiagnostic[];
    },
  ) {
    super(message);
    this.name = "GeminiProviderError";
  }
}

export function prepareAnalysisRequest(
  analysisMode: AnalysisMode,
  rawJobDescription?: string,
) {
  if (analysisMode !== "role_readiness" && analysisMode !== "job_match") {
    throw new AnalysisInputError(
      "Choose either general role readiness or job match analysis.",
    );
  }

  const suppliedJobDescription = rawJobDescription?.trim() || undefined;
  if (analysisMode === "job_match" && !suppliedJobDescription) {
    throw new AnalysisInputError(
      "Add a job description to run a specific job match.",
    );
  }

  return {
    analysisMode,
    jobDescription:
      analysisMode === "job_match" ? suppliedJobDescription : undefined,
  };
}

export async function runGeminiModelCandidates<T>(
  models: readonly string[],
  invoke: (model: string, modeRetry: boolean) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  let modeRetryUsed = false;

  for (const model of models) {
    try {
      return await invoke(model, false);
    } catch (error) {
      lastError = error;
      if (!(error instanceof GeminiProviderError)) throw error;
      if (error.status === 503 || error.diagnostics?.tryNextModel) continue;

      if (error.modeMismatch && !modeRetryUsed) {
        modeRetryUsed = true;
        try {
          return await invoke(model, true);
        } catch (retryError) {
          lastError = retryError;
          if (
            retryError instanceof GeminiProviderError &&
            retryError.status === 503
          )
            continue;
          throw retryError;
        }
      }

      throw error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new GeminiProviderError(
        503,
        "Gemini is temporarily unavailable. Please try again in a moment.",
      );
}

export function normalizeResumeText(raw: string): string {
  return raw
    .replace(/\u0000/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isReadableResumeText(text: string): boolean {
  const normalized = normalizeResumeText(text);
  const nonWhitespace = normalized.replace(/\s/g, "");
  const meaningfulCharacters = normalized.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

  return (
    normalized.length >= 50 &&
    meaningfulCharacters >= 30 &&
    nonWhitespace.length > 0 &&
    meaningfulCharacters / nonWhitespace.length >= 0.35
  );
}

export function truncateAtTextBoundary(
  text: string,
  limit: number,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };

  const prefix = text.slice(0, limit);
  const boundary = Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf(" "));
  const safeEnd = boundary >= limit * 0.8 ? boundary : limit;

  return { text: prefix.slice(0, safeEnd).trimEnd(), truncated: true };
}

export type EvidenceVerification =
  "exact" | "formatting_normalized" | "unsupported";

export type EvidenceDiagnosticCategory =
  | "EMPTY_EVIDENCE"
  | "EXACT_MATCH"
  | "NORMALIZED_MATCH"
  | "PARTIAL_MATCH"
  | "NOT_FOUND"
  | "SOURCE_TEXT_MISMATCH"
  | "POSSIBLE_TRUNCATION";

export type EvidenceDiagnostic = {
  fieldPath: string;
  arrayPath: string;
  itemIndex: number;
  source: "resume" | "job_description";
  category: EvidenceDiagnosticCategory;
  likelyCause?: string;
  excerptLength: number;
  sourceLength: number;
  excerpt?: string;
  sourceContext?: string;
};

export type GeminiAttemptDiagnostic = {
  model: string;
  modeRetry: boolean;
  evidenceRepairAttempted: boolean;
  evidenceRetrySucceeded: boolean;
  providerStatus?: number;
  failureCategory?: string;
  evidenceDiagnostics?: EvidenceDiagnostic[];
};

export type EvidenceDiagnosticOptions = {
  originalResumeText?: string;
  inputTruncated?: boolean;
  includeSensitiveContext?: boolean;
};

type EvidenceArrayEntry = {
  arrayPath: string;
  itemIndex: number;
  source: "resume" | "job_description";
  excerpt: string;
};

function evidenceTokens(text: string): string[] {
  const normalized = text
    .normalize("NFKC")
    .replace(/[\u00ad\u200b-\u200d\ufeff]/gi, "")
    .replace(
      /([\p{L}\p{N}])[-\u2010-\u2015][ \t\u00a0]*\r?\n[ \t\u00a0]*([\p{L}\p{N}])/gu,
      "$1$2",
    )
    .toLocaleLowerCase();

  return normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
}

function hasSharedTokenPair(first: string[], second: string[]): boolean {
  if (first.length < 2 || second.length < 2) return false;
  const firstPairs = new Set(
    first.slice(1).map((token, index) => `${first[index]}\u0000${token}`),
  );
  return second
    .slice(1)
    .some((token, index) => firstPairs.has(`${second[index]}\u0000${token}`));
}

export function getEvidenceSourceContext(
  source: string,
  excerpt: string,
): string {
  const sourceTokens = evidenceTokens(source);
  const excerptTokens = evidenceTokens(excerpt);
  const sourceTokenSet = new Set(sourceTokens);
  const bestToken =
    excerptTokens.find(
      (token) => token.length >= 4 && sourceTokenSet.has(token),
    ) ?? excerptTokens.find((token) => sourceTokenSet.has(token));

  if (!bestToken) return "";
  const tokenIndex = source.toLocaleLowerCase().indexOf(bestToken);
  if (tokenIndex < 0) return "";
  const start = Math.max(0, tokenIndex - 100);
  const end = Math.min(source.length, tokenIndex + bestToken.length + 180);
  const context = source.slice(start, end);
  return context.length < source.length ? context : "";
}

function diagnoseEvidence(
  entry: EvidenceArrayEntry,
  sourceText: string,
  alternateSourceText: string | undefined,
  options: EvidenceDiagnosticOptions,
): EvidenceDiagnostic {
  const excerpt = entry.excerpt;
  let category: EvidenceDiagnosticCategory;
  let likelyCause: string | undefined;

  if (!excerpt.trim()) {
    category = "EMPTY_EVIDENCE";
    likelyCause = "The model returned an empty evidence excerpt.";
  } else {
    const verification = verifyEvidenceText(sourceText, excerpt);
    if (verification === "exact") {
      category = "EXACT_MATCH";
    } else if (verification === "formatting_normalized") {
      category = "NORMALIZED_MATCH";
    } else if (
      entry.source === "resume" &&
      options.inputTruncated &&
      options.originalResumeText &&
      verifyEvidenceText(options.originalResumeText, excerpt) !== "unsupported"
    ) {
      category = "POSSIBLE_TRUNCATION";
      likelyCause =
        "The excerpt occurs in the full submitted resume but not in the truncated text sent to Gemini.";
    } else if (
      alternateSourceText &&
      verifyEvidenceText(alternateSourceText, excerpt) !== "unsupported"
    ) {
      category = "SOURCE_TEXT_MISMATCH";
      likelyCause = "The excerpt matches the other supplied text source.";
    } else if (
      hasSharedTokenPair(evidenceTokens(sourceText), evidenceTokens(excerpt))
    ) {
      category = "PARTIAL_MATCH";
      likelyCause =
        "Only part of the excerpt appears in the source; it may be paraphrased or combined with unsupported wording.";
    } else {
      category = "NOT_FOUND";
      likelyCause =
        "The excerpt may be paraphrased, fabricated, or absent from the supplied source.";
    }
  }

  const diagnostic: EvidenceDiagnostic = {
    fieldPath: `${entry.arrayPath}[${entry.itemIndex}].excerpt`,
    arrayPath: entry.arrayPath,
    itemIndex: entry.itemIndex,
    source: entry.source,
    category,
    likelyCause,
    excerptLength: excerpt.length,
    sourceLength: sourceText.length,
  };
  if (options.includeSensitiveContext) {
    const sourceTokens = evidenceTokens(sourceText);
    const excerptTokens = evidenceTokens(excerpt);
    const coversWholeSource =
      sourceTokens.length > 0 &&
      sourceTokens.length === excerptTokens.length &&
      containsTokenSequence(excerptTokens, sourceTokens);
    if (!coversWholeSource) diagnostic.excerpt = excerpt.slice(0, 300);
    diagnostic.sourceContext = getEvidenceSourceContext(sourceText, excerpt);
  }
  return diagnostic;
}

function findEmptyEvidenceEntries(value: unknown): EvidenceArrayEntry[] {
  if (!isPlainRecord(value)) return [];
  const entries: EvidenceArrayEntry[] = [];
  const addEntries = (items: unknown, arrayPath: string) => {
    if (!Array.isArray(items)) return;
    items.forEach((item, itemIndex) => {
      if (
        isPlainRecord(item) &&
        (item.source === "resume" || item.source === "job_description") &&
        typeof item.excerpt === "string" &&
        !item.excerpt.trim()
      ) {
        entries.push({
          arrayPath,
          itemIndex,
          source: item.source,
          excerpt: item.excerpt,
        });
      }
    });
  };
  addEntries(value.evidence, "evidence");
  if (Array.isArray(value.scoreBreakdown)) {
    value.scoreBreakdown.forEach((dimension, dimensionIndex) => {
      if (isPlainRecord(dimension)) {
        addEntries(
          dimension.evidence,
          `scoreBreakdown[${dimensionIndex}].evidence`,
        );
      }
    });
  }
  if (isPlainRecord(value.keywordAnalysis)) {
    const matches = value.keywordAnalysis.matches;
    if (Array.isArray(matches)) {
      matches.forEach((match, matchIndex) => {
        if (isPlainRecord(match)) {
          addEntries(
            match.evidence,
            `keywordAnalysis.matches[${matchIndex}].evidence`,
          );
        }
      });
    }
  }
  return entries;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsTokenSequence(
  sourceTokens: string[],
  expectedTokens: string[],
): boolean {
  if (!expectedTokens.length || expectedTokens.length > sourceTokens.length)
    return false;
  for (
    let start = 0;
    start <= sourceTokens.length - expectedTokens.length;
    start += 1
  ) {
    if (
      expectedTokens.every(
        (token, index) => token === sourceTokens[start + index],
      )
    ) {
      return true;
    }
  }
  return false;
}

export function verifyEvidenceText(
  source: string,
  excerpt: string,
): EvidenceVerification {
  if (excerpt.trim().length < 8) return "unsupported";
  if (source.includes(excerpt)) return "exact";

  const sourceTokens = evidenceTokens(source);
  const excerptTokens = evidenceTokens(excerpt);
  if (excerptTokens.length < 2 || excerptTokens.length > sourceTokens.length) {
    return "unsupported";
  }

  return containsTokenSequence(sourceTokens, excerptTokens)
    ? "formatting_normalized"
    : "unsupported";
}

type LocatedEvidenceToken = {
  token: string;
  start: number;
  end: number;
};

function locatedEvidenceTokens(source: string): LocatedEvidenceToken[] {
  const tokens: LocatedEvidenceToken[] = [];
  const tokenPattern = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(source)) !== null) {
    const token = match[0].normalize("NFKC").toLowerCase();
    const start = match.index;
    const end = start + match[0].length;
    const previous = tokens[tokens.length - 1];
    const gap = previous ? source.slice(previous.end, start) : "";
    if (
      previous &&
      /^(?:[-\u2010-\u2015][ \t\u00a0]*\r?\n[ \t\u00a0]*|[\u00ad\u200b-\u200d\ufeff]+)$/u.test(
        gap,
      )
    ) {
      previous.token += token;
      previous.end = end;
    } else {
      tokens.push({ token, start, end });
    }
  }
  return tokens;
}

export function extractVerbatimSourceEvidence(
  source: string,
  term: string,
): string | undefined {
  const sourceTokens = locatedEvidenceTokens(source);
  const termTokens = evidenceTokens(term);
  if (!termTokens.length || termTokens.length > sourceTokens.length) {
    return undefined;
  }

  for (
    let startIndex = 0;
    startIndex <= sourceTokens.length - termTokens.length;
    startIndex += 1
  ) {
    if (
      !termTokens.every(
        (token, index) => token === sourceTokens[startIndex + index].token,
      )
    ) {
      continue;
    }

    let first = startIndex;
    let last = startIndex + termTokens.length - 1;
    let excerpt = source.slice(
      sourceTokens[first].start,
      sourceTokens[last].end,
    );
    while (
      (excerpt.trim().length < 8 || evidenceTokens(excerpt).length < 2) &&
      (first > 0 || last < sourceTokens.length - 1)
    ) {
      if (first > 0) first -= 1;
      if (
        (excerpt.trim().length < 8 || evidenceTokens(excerpt).length < 2) &&
        last < sourceTokens.length - 1
      ) {
        last += 1;
      }
      excerpt = source.slice(
        sourceTokens[first].start,
        sourceTokens[last].end,
      );
    }
    if (verifyEvidenceText(source, excerpt) !== "unsupported") {
      return excerpt;
    }
  }
  return undefined;
}

export function parseGeminiAnalysis(
  raw: string,
  expectedMode: AnalysisMode,
  resumeText: string,
  jobDescription?: string,
  requestedRole?: string,
  diagnosticOptions: EvidenceDiagnosticOptions = {},
): GeminiAnalysis {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AnalysisOutputError("Gemini returned malformed JSON.");
  }

  const emptyEvidence = findEmptyEvidenceEntries(value).map((entry) =>
    diagnoseEvidence(
      entry,
      entry.source === "resume" ? resumeText : (jobDescription ?? ""),
      entry.source === "resume" ? jobDescription : resumeText,
      diagnosticOptions,
    ),
  );
  if (emptyEvidence.length) {
    throw new AnalysisOutputError(
      `Gemini returned ${emptyEvidence.length} empty evidence item(s).`,
      "evidence_unverified",
      emptyEvidence,
    );
  }

  const result = GeminiAnalysisSchema.safeParse(value);
  if (!result.success) {
    const details = result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "output"}: ${issue.message}`)
      .join("; ");
    throw new AnalysisOutputError(
      `Gemini returned an incomplete or invalid structured analysis${details ? ` (${details})` : ""}.`,
    );
  }

  const analysis: GeminiAnalysis = result.data;
  if (analysis.analysisMode !== expectedMode) {
    throw new AnalysisOutputError(
      "Gemini returned an analysis mode that does not match the request.",
      "mode_mismatch",
    );
  }
  if (!analysis.targetRole.trim() || !analysis.overallAssessment.trim()) {
    throw new AnalysisOutputError(
      "Gemini returned an analysis without a target label or overall assessment.",
    );
  }
  if (!analysis.keywordAnalysis.summary.trim()) {
    throw new AnalysisOutputError(
      "Gemini returned keyword results without an explanation.",
      "keyword_contract",
    );
  }

  const actualDimensions = new Set(
    analysis.scoreBreakdown.map((item) => item.dimension),
  );
  if (
    actualDimensions.size !== SCORE_DIMENSIONS.length ||
    SCORE_DIMENSIONS.some((dimension) => !actualDimensions.has(dimension))
  ) {
    throw new AnalysisOutputError(
      "Gemini did not return exactly one score for every required dimension.",
    );
  }

  const hasTargetRole = Boolean(requestedRole?.trim());
  if (expectedMode === "job_match" && !jobDescription?.trim()) {
    throw new AnalysisOutputError(
      "A job description is required for job-match analysis.",
      "keyword_contract",
    );
  }
  const expectedKeywordSource =
    expectedMode === "job_match"
      ? "job_description"
      : hasTargetRole
        ? "role_profile"
        : "none";
  if (analysis.keywordAnalysis.source !== expectedKeywordSource) {
    throw new AnalysisOutputError(
      "Gemini returned keyword results for the wrong analysis mode.",
      "mode_mismatch",
    );
  }
  if (
    (expectedMode === "job_match" &&
      analysis.keywordAnalysis.matches.some(
        (item) => item.expectation === "role_relevant",
      )) ||
    (expectedMode === "role_readiness" &&
      analysis.keywordAnalysis.matches.some(
        (item) => item.expectation !== "role_relevant",
      ))
  ) {
    throw new AnalysisOutputError(
      "Gemini returned keyword expectations for the wrong analysis mode.",
      "mode_mismatch",
    );
  }
  if (
    expectedMode === "role_readiness" &&
    !hasTargetRole &&
    analysis.keywordAnalysis.matches.length > 0
  ) {
    throw new AnalysisOutputError(
      "Gemini returned role-specific keywords without a target role.",
      "mode_mismatch",
    );
  }

  if (expectedMode === "job_match" && jobDescription) {
    for (const match of analysis.keywordAnalysis.matches) {
      if (
        match.evidence.some(
          (evidence) => evidence.source === "job_description",
        )
      ) {
        continue;
      }
      const excerpt = extractVerbatimSourceEvidence(
        jobDescription,
        match.term,
      );
      if (excerpt) {
        match.evidence.push({
          source: "job_description",
          strength: "strong",
          excerpt,
          assessment:
            "This exact excerpt from the supplied job description contains the identified requirement.",
        });
      }
    }
  }

  const evidenceEntries: EvidenceArrayEntry[] = [
    ...analysis.evidence.map((item, itemIndex) => ({
      arrayPath: "evidence",
      itemIndex,
      source: item.source,
      excerpt: item.excerpt,
    })),
    ...analysis.scoreBreakdown.flatMap((dimension, dimensionIndex) =>
      dimension.evidence.map((item, itemIndex) => ({
        arrayPath: `scoreBreakdown[${dimensionIndex}].evidence`,
        itemIndex,
        source: item.source,
        excerpt: item.excerpt,
      })),
    ),
    ...analysis.keywordAnalysis.matches.flatMap((match, matchIndex) =>
      match.evidence.map((item, itemIndex) => ({
        arrayPath: `keywordAnalysis.matches[${matchIndex}].evidence`,
        itemIndex,
        source: item.source,
        excerpt: item.excerpt,
      })),
    ),
  ];
  const rejectedEvidence = evidenceEntries.flatMap((entry) => {
    const sourceText =
      entry.source === "resume" ? resumeText : (jobDescription ?? "");
    const alternateSourceText =
      entry.source === "resume" ? jobDescription : resumeText;
    const diagnostic = diagnoseEvidence(
      entry,
      sourceText,
      alternateSourceText,
      diagnosticOptions,
    );
    return diagnostic.category === "EXACT_MATCH" ||
      diagnostic.category === "NORMALIZED_MATCH"
      ? []
      : [diagnostic];
  });
  if (rejectedEvidence.length) {
    const categories = Array.from(
      new Set(rejectedEvidence.map((item) => item.category)),
    ).join(", ");
    throw new AnalysisOutputError(
      `Gemini returned ${rejectedEvidence.length} unverified evidence item(s) (${categories}).`,
      "evidence_unverified",
      rejectedEvidence,
    );
  }

  for (const [matchIndex, item] of analysis.keywordAnalysis.matches.entries()) {
    if (!item.term.trim()) {
      throw new AnalysisOutputError(
        "Gemini returned a keyword without a term.",
        "keyword_contract",
      );
    }
    const resumeEvidence = item.evidence.filter(
      (evidence) => evidence.source === "resume",
    );
    const hasJobDescriptionEvidence = item.evidence.some(
      (evidence) => evidence.source === "job_description",
    );

    if (
      expectedMode === "job_match" &&
      (!jobDescription?.trim() || !hasJobDescriptionEvidence)
    ) {
      throw new AnalysisOutputError(
        `Gemini returned a job-match keyword without verifiable job-description evidence at keywordAnalysis.matches[${matchIndex}].evidence.`,
        "keyword_contract",
      );
    }
    if (
      expectedMode === "job_match" &&
      !containsTokenSequence(
        evidenceTokens(jobDescription ?? ""),
        evidenceTokens(item.term),
      )
    ) {
      throw new AnalysisOutputError(
        "Gemini identified a job-match keyword that is not present in the supplied job description.",
        "keyword_contract",
      );
    }
    if (item.status === "not_evidenced") {
      if (resumeEvidence.some((evidence) => evidence.strength !== "weak")) {
        throw new AnalysisOutputError(
          "Gemini marked a keyword as not evidenced despite citing supporting resume evidence.",
          "keyword_contract",
        );
      }
    } else if (
      !resumeEvidence.some((evidence) => evidence.strength !== "weak")
    ) {
      throw new AnalysisOutputError(
        "Gemini classified a keyword as matched without supporting resume evidence.",
        "keyword_contract",
      );
    } else if (
      item.status === "strong" &&
      !resumeEvidence.some((evidence) => evidence.strength === "strong")
    ) {
      throw new AnalysisOutputError(
        "Gemini classified a keyword as strongly matched without strong resume evidence.",
        "keyword_contract",
      );
    }
  }

  return analysis;
}

export function calculateScoreBreakdown(
  dimensions: GeminiAnalysis["scoreBreakdown"],
): ResumeAnalysis["scoreBreakdown"] {
  const byDimension = new Map(dimensions.map((item) => [item.dimension, item]));
  if (
    byDimension.size !== SCORE_DIMENSIONS.length ||
    SCORE_DIMENSIONS.some((dimension) => !byDimension.has(dimension))
  ) {
    throw new AnalysisOutputError(
      "A score is required for each rubric dimension exactly once.",
    );
  }

  return SCORE_DIMENSIONS.map((dimension) => {
    const item = byDimension.get(dimension);
    if (
      !item ||
      !Number.isInteger(item.score) ||
      item.score < 0 ||
      item.score > 100
    ) {
      throw new AnalysisOutputError(
        `The ${dimension} score must be an integer from 0 to 100.`,
      );
    }

    const weight = SCORE_DIMENSION_WEIGHTS[dimension];
    return {
      ...item,
      weight,
      weightedContribution: Number(((item.score * weight) / 100).toFixed(2)),
    };
  });
}

export function calculateOverallScore(
  scoreBreakdown: ResumeAnalysis["scoreBreakdown"],
): number {
  return Math.round(
    scoreBreakdown.reduce(
      (total, item) => total + item.weightedContribution,
      0,
    ),
  );
}

export function buildAnalysisResponse(
  modelAnalysis: GeminiAnalysis,
  options: {
    analysisMode: AnalysisMode;
    targetRole?: string;
    inputTruncated: boolean;
  },
): ResumeAnalysis {
  if (modelAnalysis.analysisMode !== options.analysisMode) {
    throw new AnalysisOutputError(
      "The analysis mode changed before the response was assembled.",
      "mode_mismatch",
    );
  }

  const scoreBreakdown = calculateScoreBreakdown(modelAnalysis.scoreBreakdown);
  const overallScore = calculateOverallScore(scoreBreakdown);
  const targetRole =
    options.targetRole?.trim() ||
    (options.analysisMode === "role_readiness"
      ? "General CV quality"
      : modelAnalysis.targetRole.trim());
  const limitations = [
    ...modelAnalysis.limitations,
    "ATS feedback is an estimate based on extracted text; PDF layout and reading order may not be preserved.",
  ];

  if (options.analysisMode === "role_readiness") {
    limitations.push(
      "No job description was supplied; this is a general role-readiness or CV-quality assessment.",
    );
  }
  if (options.inputTruncated) {
    limitations.push(
      `The extracted resume text exceeded ${MAX_ANALYSIS_RESUME_CHARS.toLocaleString()} characters; only its beginning was analyzed.`,
    );
  }

  const uniqueLimitations = [...new Set(limitations)];
  const atsFeedback = [
    modelAnalysis.atsAssessment.summary,
    ...modelAnalysis.atsAssessment.formattingIndicators,
    modelAnalysis.keywordAnalysis.summary,
  ].filter(Boolean);
  const missingSkills = [
    ...(scoreBreakdown.find((item) => item.dimension === "relevant_skills")
      ?.gaps ?? []),
    ...modelAnalysis.keywordAnalysis.matches
      .filter((item) => item.status === "not_evidenced")
      .map((item) => `${item.term} is not evidenced in the resume.`),
  ];

  return AnalyzeResumeResponse.parse({
    score: overallScore,
    role: targetRole,
    strengths: modelAnalysis.strengths,
    missingSkills: [...new Set(missingSkills)],
    suggestions: modelAnalysis.recommendations.map(
      (item) =>
        `${item.priority.toUpperCase()}: ${item.issue} ${item.improvement}`,
    ),
    atsFeedback,
    recommendation: modelAnalysis.overallAssessment,
    analysisMode: options.analysisMode,
    targetRole,
    overallScore,
    overallAssessment: modelAnalysis.overallAssessment,
    scoreBreakdown,
    evidence: modelAnalysis.evidence,
    missingEvidence: modelAnalysis.missingEvidence,
    criticalIssues: modelAnalysis.criticalIssues,
    recommendations: modelAnalysis.recommendations,
    atsAssessment: modelAnalysis.atsAssessment,
    keywordAnalysis: modelAnalysis.keywordAnalysis,
    confidence: modelAnalysis.confidence,
    limitations: uniqueLimitations,
    inputTruncated: options.inputTruncated,
    emailSent: false,
  });
}
