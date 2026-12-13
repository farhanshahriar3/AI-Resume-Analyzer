import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeWithGemini,
  callGeminiModel,
  type GeminiRequest,
} from "./resume";

const resumeText =
  "Worked as a software developer on the data platform for four years.";
const exactExcerpt = "Worked as a software developer on the data platform";

function createAnalysis(excerpt: string) {
  const dimensions = [
    "role_job_alignment",
    "relevant_skills",
    "achievements_impact",
    "experience_education_fit",
    "clarity_organization",
    "ats_readability_keyword_coverage",
  ] as const;
  return {
    analysisMode: "role_readiness",
    targetRole: "General CV quality",
    overallAssessment: "The resume provides a clear technical foundation.",
    scoreBreakdown: dimensions.map((dimension) => ({
      dimension,
      score: 70,
      explanation: "Assessment based on supplied resume text.",
      evidence: [],
      gaps: [],
      recommendations: [],
    })),
    evidence: [
      {
        source: "resume",
        strength: "strong",
        excerpt,
        assessment: "This supports software development experience.",
      },
    ],
    strengths: [],
    missingEvidence: [],
    criticalIssues: [],
    recommendations: [],
    atsAssessment: {
      summary: "The resume includes readable text.",
      sectionHeadings: [],
      strongestSections: [],
      contactInformation: "Not evident.",
      employmentEducation: "Not evident.",
      dateConsistency: "Not assessed.",
      formattingIndicators: [],
    },
    keywordAnalysis: {
      source: "none",
      summary: "No role-specific keywords were requested.",
      matches: [],
    },
    confidence: {
      score: 60,
      explanation: "Confidence reflects the available text.",
    },
    limitations: [],
  };
}

function geminiResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function withMockedFetch(
  responses: Response[],
  callback: (requests: Array<{ url: string; body: string }>) => Promise<void>,
) {
  return async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      requests.push({
        url: String(input).replace(/\?key=[^&]+/, "?key=[redacted]"),
        body: String(init?.body ?? ""),
      });
      const response = responses.shift();
      if (!response) throw new Error("Unexpected Gemini request in test.");
      return response;
    }) as typeof fetch;
    try {
      await callback(requests);
    } finally {
      globalThis.fetch = originalFetch;
    }
  };
}

const input: GeminiRequest = {
  analysisMode: "role_readiness",
  resumeText,
  targetRole: undefined,
  inputTruncated: false,
};

test(
  "repairs only rejected evidence once and revalidates the final analysis",
  withMockedFetch(
    [
      geminiResponse(
        JSON.stringify(createAnalysis("Led platform engineering.")),
      ),
      geminiResponse(
        JSON.stringify({
          repairs: [
            {
              fieldPath: "evidence[0].excerpt",
              available: true,
              replacement: {
                source: "resume",
                strength: "strong",
                excerpt: exactExcerpt,
                assessment: "This supports software development experience.",
              },
            },
          ],
        }),
      ),
    ],
    async (requests) => {
      const result = await callGeminiModel(
        "gemini-test",
        input,
        "test-key-not-used",
      );
      assert.equal(result.model, "gemini-test");
      assert.equal(result.evidenceRepairAttempted, true);
      assert.equal(result.evidenceRetrySucceeded, true);
      assert.equal(result.analysis.evidence[0].excerpt, exactExcerpt);
      assert.equal(requests.length, 2);
      assert.match(requests[0].url, /models\/gemini-test/);
      assert.match(requests[0].body, new RegExp(resumeText));
      assert.match(requests[1].body, /Correct only the listed evidence items/);
      assert.doesNotMatch(requests[1].url, /test-key-not-used/);
    },
  ),
);

test(
  "removes an unavailable citation instead of accepting unsupported evidence",
  withMockedFetch(
    [
      geminiResponse(
        JSON.stringify(createAnalysis("Led platform engineering.")),
      ),
      geminiResponse(
        JSON.stringify({
          repairs: [
            {
              fieldPath: "evidence[0].excerpt",
              available: false,
              replacement: {
                source: "resume",
                strength: "weak",
                excerpt: "",
                assessment: "No exact supporting excerpt is available.",
              },
            },
          ],
        }),
      ),
    ],
    async () => {
      const result = await callGeminiModel(
        "gemini-test",
        input,
        "test-key-not-used",
      );
      assert.equal(result.analysis.evidence.length, 0);
      assert.equal(result.evidenceRetrySucceeded, true);
    },
  ),
);

test(
  "uses the identical truncated resume text in Gemini's prompt and verification",
  withMockedFetch(
    [
      geminiResponse(
        JSON.stringify(createAnalysis("Worked as a software developer")),
      ),
    ],
    async (requests) => {
      const truncated = {
        ...input,
        resumeText: "Worked as a software developer on the data platform.",
        originalResumeText:
          "Worked as a software developer on the data platform. " +
          "This additional section was outside the Gemini input limit.",
        inputTruncated: true,
      };
      const result = await callGeminiModel(
        "gemini-test",
        truncated,
        "test-key-not-used",
      );
      const request = JSON.parse(requests[0].body) as {
        contents: Array<{ parts: Array<{ text: string }> }>;
      };
      const prompt = request.contents[0].parts[0].text;
      assert.match(
        prompt,
        /Worked as a software developer on the data platform\./,
      );
      assert.doesNotMatch(prompt, /additional section was outside/);
      assert.equal(
        result.analysis.evidence[0].excerpt,
        "Worked as a software developer",
      );
    },
  ),
);

test(
  "rejects a paraphrase returned by the evidence repair and does not retry again",
  withMockedFetch(
    [
      geminiResponse(
        JSON.stringify(createAnalysis("Led platform engineering.")),
      ),
      geminiResponse(
        JSON.stringify({
          repairs: [
            {
              fieldPath: "evidence[0].excerpt",
              available: true,
              replacement: {
                source: "resume",
                strength: "strong",
                excerpt: "Engineered the platform for several years",
                assessment: "This supports software development experience.",
              },
            },
          ],
        }),
      ),
    ],
    async (requests) => {
      await assert.rejects(
        callGeminiModel("gemini-test", input, "test-key-not-used"),
        (error: unknown) =>
          error instanceof Error &&
          /after one targeted repair attempt/.test(error.message) &&
          "diagnostics" in error &&
          (error as { diagnostics?: { model?: string } }).diagnostics?.model ===
            "gemini-test",
      );
      assert.equal(requests.length, 2);
    },
  ),
);

test(
  "falls back to the next Gemini model after the one permitted evidence repair fails",
  withMockedFetch(
    [
      geminiResponse(
        JSON.stringify(createAnalysis("Led platform engineering.")),
      ),
      geminiResponse(
        JSON.stringify({
          repairs: [
            {
              fieldPath: "evidence[0].excerpt",
              available: true,
              replacement: {
                source: "resume",
                strength: "strong",
                excerpt: "Engineered the platform for several years",
                assessment: "This supports software development experience.",
              },
            },
          ],
        }),
      ),
      geminiResponse(JSON.stringify(createAnalysis(exactExcerpt))),
    ],
    async (requests) => {
      const originalModel = process.env.GEMINI_MODEL;
      process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
      try {
        const result = await analyzeWithGemini(input, "test-key-not-used");
        assert.equal(result.model, "gemini-3.5-flash");
        assert.equal(result.evidenceRepairAttempted, true);
        assert.equal(result.evidenceRetrySucceeded, false);
        assert.equal(result.analysis.evidence[0].excerpt, exactExcerpt);
        assert.equal(result.attempts.length, 2);
        assert.equal(
          result.attempts[0].failureCategory,
          "evidence_validation_failed",
        );
        assert.equal(
          result.attempts[0].evidenceDiagnostics?.[0]?.category,
          "PARTIAL_MATCH",
        );
        assert.deepEqual(
          requests.map(
            (request) => request.url.match(/models\/([^/:?]+)/)?.[1],
          ),
          [
            "gemini-3.5-flash-lite",
            "gemini-3.5-flash-lite",
            "gemini-3.5-flash",
          ],
        );
      } finally {
        if (originalModel === undefined) delete process.env.GEMINI_MODEL;
        else process.env.GEMINI_MODEL = originalModel;
      }
    },
  ),
);
