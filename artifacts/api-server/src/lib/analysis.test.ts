import assert from "node:assert/strict";
import test from "node:test";
import { AnalyzeResumeBody } from "@workspace/api-zod";
import {
  AnalysisInputError,
  AnalysisOutputError,
  buildAnalysisResponse,
  calculateOverallScore,
  calculateScoreBreakdown,
  extractVerbatimSourceEvidence,
  GeminiProviderError,
  isReadableResumeText,
  normalizeResumeText,
  parseGeminiAnalysis,
  prepareAnalysisRequest,
  runGeminiModelCandidates,
  SCORE_DIMENSION_WEIGHTS,
  truncateAtTextBoundary,
  type GeminiAnalysis,
  verifyEvidenceText,
} from "./analysis";

const resumeText =
  "Developed a React dashboard with REST API integration for 15,000 users.";
const jobDescription = "Required: React and REST APIs. Preferred: AWS.";
const excerpt = "Developed a React dashboard with REST API integration";
const jobDescriptionExcerpt = "Required: React and REST APIs.";

const dimensionNames = Object.keys(SCORE_DIMENSION_WEIGHTS) as Array<
  keyof typeof SCORE_DIMENSION_WEIGHTS
>;

function createGeminiAnalysis(
  overrides: Partial<GeminiAnalysis> = {},
): GeminiAnalysis {
  const evidence = {
    source: "resume" as const,
    strength: "strong" as const,
    excerpt,
    assessment:
      "The resume describes a delivered React dashboard with API integration.",
  };
  const jobDescriptionEvidence = {
    source: "job_description" as const,
    strength: "strong" as const,
    excerpt: jobDescriptionExcerpt,
    assessment:
      "The job description lists React and REST APIs as requirements.",
  };

  return {
    analysisMode: "job_match",
    targetRole: "Frontend Developer",
    overallAssessment:
      "The resume shows relevant frontend and API integration evidence.",
    scoreBreakdown: dimensionNames.map((dimension, index) => ({
      dimension,
      score: 100 - index * 10,
      explanation: "Assessment based on the submitted resume evidence.",
      evidence: [evidence],
      gaps: [],
      recommendations: [],
    })),
    evidence: [evidence],
    strengths: ["Developed a React dashboard with REST API integration."],
    missingEvidence: [
      "Production deployment experience is not evident in the resume.",
    ],
    criticalIssues: [],
    recommendations: [
      {
        priority: "high",
        issue: "Deployment outcomes are not described.",
        whyItMatters:
          "Deployment evidence helps show ownership beyond implementation.",
        section: "Projects",
        improvement: "Add deployment details if applicable.",
        informationNeeded: "Deployment platform and responsibilities, if any.",
      },
    ],
    atsAssessment: {
      summary: "The extracted text includes relevant role terminology.",
      sectionHeadings: ["Projects"],
      strongestSections: ["Projects"],
      contactInformation: "Contact details are present in the extracted text.",
      employmentEducation: "Project experience is identifiable.",
      dateConsistency: "Dates should be reviewed against the original PDF.",
      formattingIndicators: [
        "Visual layout cannot be verified from extracted text.",
      ],
    },
    keywordAnalysis: {
      source: "job_description",
      summary: "React is supported by project evidence.",
      matches: [
        {
          term: "React",
          expectation: "required",
          status: "strong",
          evidence: [evidence, jobDescriptionEvidence],
        },
      ],
    },
    confidence: {
      score: 82,
      explanation:
        "The resume contains direct project evidence for several required skills.",
    },
    limitations: [],
    ...overrides,
  };
}

test("uses fixed rubric weights and calculates the final score on the backend", () => {
  const modelAnalysis = createGeminiAnalysis();
  const scoreBreakdown = calculateScoreBreakdown(modelAnalysis.scoreBreakdown);

  assert.equal(
    Object.values(SCORE_DIMENSION_WEIGHTS).reduce(
      (sum, weight) => sum + weight,
      0,
    ),
    100,
  );
  assert.deepEqual(
    scoreBreakdown.map((item) => item.weight),
    [25, 20, 20, 15, 10, 10],
  );
  assert.deepEqual(
    scoreBreakdown.map((item) => item.weightedContribution),
    [25, 18, 16, 10.5, 6, 5],
  );
  assert.equal(calculateOverallScore(scoreBreakdown), 81);

  const response = buildAnalysisResponse(modelAnalysis, {
    analysisMode: "job_match",
    targetRole: "Frontend Developer",
    inputTruncated: false,
  });
  assert.equal(response.overallScore, 81);
  assert.equal(response.score, response.overallScore);
});

test("keeps legacy response aliases semantically aligned", () => {
  const modelAnalysis = createGeminiAnalysis({
    missingEvidence: ["Education details are not evident in the resume."],
    scoreBreakdown: createGeminiAnalysis().scoreBreakdown.map((item) =>
      item.dimension === "relevant_skills"
        ? { ...item, gaps: ["Kubernetes deployment is not evidenced."] }
        : item,
    ),
  });
  const response = buildAnalysisResponse(modelAnalysis, {
    analysisMode: "job_match",
    targetRole: "Frontend Developer",
    inputTruncated: false,
  });

  assert.deepEqual(response.missingSkills, [
    "Kubernetes deployment is not evidenced.",
  ]);
  assert.equal(response.recommendation, response.overallAssessment);
  assert.equal(response.role, response.targetRole);
});

test("rejects malformed, incomplete, duplicate, and out-of-range model output", () => {
  assert.throws(
    () => parseGeminiAnalysis("{", "job_match", resumeText, jobDescription),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      /malformed JSON/.test(error.message),
  );

  const missingDimension = createGeminiAnalysis();
  missingDimension.scoreBreakdown.pop();
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(missingDimension),
      "job_match",
      resumeText,
      jobDescription,
    ),
  );

  const duplicateDimension = createGeminiAnalysis();
  duplicateDimension.scoreBreakdown[5].dimension =
    duplicateDimension.scoreBreakdown[0].dimension;
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(duplicateDimension),
      "job_match",
      resumeText,
      jobDescription,
    ),
  );

  const invalidScore = createGeminiAnalysis();
  invalidScore.scoreBreakdown[0].score = 101;
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(invalidScore),
      "job_match",
      resumeText,
      jobDescription,
    ),
  );

  const modelSuppliedWeight = JSON.parse(
    JSON.stringify(createGeminiAnalysis()),
  ) as Record<string, unknown>;
  (
    modelSuppliedWeight.scoreBreakdown as Array<Record<string, unknown>>
  )[0].weight = 99;
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(modelSuppliedWeight),
      "job_match",
      resumeText,
      jobDescription,
    ),
  );
});

test("requires cited evidence to occur in the supplied resume or job description", () => {
  const invalidEvidence = createGeminiAnalysis({
    evidence: [
      {
        source: "resume",
        strength: "strong",
        excerpt: "Led a 40% revenue increase through cloud migration",
        assessment: "This detail is not in the resume.",
      },
    ],
  });

  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(invalidEvidence),
        "job_match",
        resumeText,
        jobDescription,
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      error.code === "evidence_unverified" &&
      error.evidenceDiagnostics?.[0]?.category === "NOT_FOUND" &&
      error.evidenceDiagnostics[0].fieldPath === "evidence[0].excerpt",
  );
});

test("classifies rejected evidence without exposing excerpt text by default", () => {
  const cases = [
    {
      expected: "EMPTY_EVIDENCE",
      excerpt: "",
      source: "resume" as const,
      sourceText: resumeText,
    },
    {
      expected: "PARTIAL_MATCH",
      excerpt: "Developed a React dashboard that increased sales by 37%.",
      source: "resume" as const,
      sourceText: resumeText,
    },
    {
      expected: "SOURCE_TEXT_MISMATCH",
      excerpt: jobDescriptionExcerpt,
      source: "resume" as const,
      sourceText: resumeText,
    },
    {
      expected: "NOT_FOUND",
      excerpt: "Fabricated leadership and revenue achievement.",
      source: "resume" as const,
      sourceText: resumeText,
    },
  ] as const;

  for (const diagnosticCase of cases) {
    const invalid = createGeminiAnalysis({
      evidence: [
        {
          source: diagnosticCase.source,
          strength: "strong",
          excerpt: diagnosticCase.excerpt,
          assessment: "The model cited an unsupported excerpt.",
        },
      ],
    });
    assert.throws(
      () =>
        parseGeminiAnalysis(
          JSON.stringify(invalid),
          "job_match",
          diagnosticCase.sourceText,
          jobDescription,
        ),
      (error: unknown) =>
        error instanceof AnalysisOutputError &&
        error.evidenceDiagnostics?.[0]?.category === diagnosticCase.expected &&
        error.evidenceDiagnostics[0].excerpt === undefined,
    );
  }
});

test("diagnoses evidence available only beyond the truncated Gemini input", () => {
  const missingExcerpt =
    "Recently promoted to Principal Engineer, leading eight teams.";
  const invalid = createGeminiAnalysis({
    evidence: [
      {
        source: "resume",
        strength: "strong",
        excerpt: missingExcerpt,
        assessment: "This detail was beyond the submitted model input.",
      },
    ],
  });
  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(invalid),
        "job_match",
        resumeText,
        jobDescription,
        undefined,
        {
          originalResumeText: `${resumeText}\n${missingExcerpt}`,
          inputTruncated: true,
        },
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      error.evidenceDiagnostics?.[0]?.category === "POSSIBLE_TRUNCATION",
  );
});

test("limits opt-in sensitive diagnostics to the rejected excerpt and a short context", () => {
  const longResume = `${resumeText}\n${"Additional project details and responsibilities. ".repeat(20)}`;
  const rejectedExcerpt =
    "Developed a React dashboard that increased sales by 37%.";
  const invalid = createGeminiAnalysis({
    evidence: [
      {
        source: "resume",
        strength: "strong",
        excerpt: rejectedExcerpt,
        assessment: "The model added unsupported outcome wording.",
      },
    ],
  });

  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(invalid),
        "job_match",
        longResume,
        jobDescription,
        undefined,
        { includeSensitiveContext: true },
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      error.evidenceDiagnostics?.[0]?.excerpt === rejectedExcerpt &&
      (error.evidenceDiagnostics[0].sourceContext?.length ?? 0) <= 280 &&
      error.evidenceDiagnostics[0].sourceContext !== longResume,
  );
});

test("allows a scoring dimension to explicitly have no supporting evidence", () => {
  const analysis = createGeminiAnalysis();
  analysis.scoreBreakdown[0].evidence = [];
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(analysis),
      "job_match",
      resumeText,
      jobDescription,
    ).scoreBreakdown[0].evidence.length,
    0,
  );
});

test("matches exact evidence and harmless PDF text-formatting differences only", () => {
  assert.equal(
    verifyEvidenceText(
      "Built a reliable Node.js service.",
      "Built a reliable Node.js service.",
    ),
    "exact",
  );
  assert.equal(
    verifyEvidenceText(
      "Built a reliable\tNode.js service.",
      "built a reliable Node.js\nservice",
    ),
    "formatting_normalized",
  );
  assert.equal(
    verifyEvidenceText(
      "“Built,” tested—and shipped services.”",
      "Built tested and shipped services",
    ),
    "formatting_normalized",
  );
  assert.equal(
    verifyEvidenceText(
      "Ｄｅｓｉｇｎｅｄ a scalable service.",
      "Designed a scalable service",
    ),
    "formatting_normalized",
  );
  assert.equal(
    verifyEvidenceText(
      "Coordinated cross-functional\nteams.",
      "Coordinated cross-functional teams",
    ),
    "formatting_normalized",
  );
  assert.equal(
    verifyEvidenceText(
      "Improved coor-\ndinated customer support.",
      "Improved coordinated customer support",
    ),
    "formatting_normalized",
  );
  assert.equal(
    verifyEvidenceText(
      "• Reduced page load time by 35%.",
      "Reduced page load time by 35 percent",
    ),
    "unsupported",
  );
  assert.equal(
    verifyEvidenceText("Supported 15,000 users.", "Supported 15000 users"),
    "unsupported",
  );
  assert.equal(
    verifyEvidenceText(
      "Designed and maintained a customer analytics platform.",
      "Led development of a customer analytics platform",
    ),
    "unsupported",
  );
  assert.equal(
    verifyEvidenceText(
      "Delivered clear project outcomes.",
      "Invented a fabricated result",
    ),
    "unsupported",
  );
});

test("does not treat an unsupported skills-list mention as demonstrated evidence", () => {
  const skillsOnlyResume = `${resumeText}\nSkills: Kubernetes`;
  const weakEvidence = {
    source: "resume" as const,
    strength: "weak" as const,
    excerpt: "Skills: Kubernetes",
    assessment:
      "Kubernetes appears only in the skills list, without project or work context.",
  };
  const analysis = createGeminiAnalysis({
    analysisMode: "role_readiness",
    scoreBreakdown: createGeminiAnalysis().scoreBreakdown.map((item) =>
      item.dimension === "relevant_skills"
        ? {
            ...item,
            score: 25,
            evidence: [weakEvidence],
            gaps: [
              "Kubernetes is listed but not supported by project or work details.",
            ],
          }
        : item,
    ),
    keywordAnalysis: {
      source: "role_profile",
      summary:
        "Kubernetes is mentioned but has no supporting project or work evidence.",
      matches: [
        {
          term: "Kubernetes",
          expectation: "role_relevant",
          status: "partial",
          evidence: [weakEvidence],
        },
      ],
    },
  });

  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(analysis),
        "role_readiness",
        skillsOnlyResume,
        undefined,
        "Backend Developer",
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      /without supporting resume evidence/.test(error.message),
  );
  analysis.keywordAnalysis.matches[0].status = "not_evidenced";
  const parsed = parseGeminiAnalysis(
    JSON.stringify(analysis),
    "role_readiness",
    skillsOnlyResume,
    undefined,
    "Backend Developer",
  );
  assert.equal(
    parsed.scoreBreakdown.find((item) => item.dimension === "relevant_skills")
      ?.score,
    25,
  );
  assert.equal(parsed.keywordAnalysis.matches[0].status, "not_evidenced");
});

test("accepts measurable achievements only when their excerpt is present in the resume", () => {
  const achievement =
    "Reduced monthly report generation time by 35% by automating data reconciliation.";
  const textWithAchievement = `${resumeText}\n${achievement}`;
  const evidence = {
    source: "resume" as const,
    strength: "strong" as const,
    excerpt: achievement,
    assessment: "The resume states a specific outcome and how it was achieved.",
  };
  const analysis = createGeminiAnalysis({
    evidence: [evidence],
    scoreBreakdown: createGeminiAnalysis().scoreBreakdown.map((item) =>
      item.dimension === "achievements_impact"
        ? { ...item, evidence: [evidence] }
        : item,
    ),
  });

  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(analysis),
      "job_match",
      textWithAchievement,
      jobDescription,
    ).evidence[0].excerpt,
    achievement,
  );
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(analysis),
      "job_match",
      resumeText,
      jobDescription,
    ),
  );
});

test("distinguishes a job requirement not evidenced in the resume", () => {
  const jobText =
    "Required: Kubernetes deployment experience. Preferred: Terraform.";
  const jobEvidence = {
    source: "job_description" as const,
    strength: "moderate" as const,
    excerpt: "Required: Kubernetes deployment experience",
    assessment: "The job description lists Kubernetes deployment as required.",
  };
  const analysis = createGeminiAnalysis({
    keywordAnalysis: {
      source: "job_description",
      summary:
        "The required Kubernetes experience is not evidenced in the resume.",
      matches: [
        {
          term: "Kubernetes",
          expectation: "required",
          status: "not_evidenced",
          evidence: [jobEvidence],
        },
      ],
    },
    missingEvidence: [
      "Kubernetes deployment experience is not evident in the resume.",
    ],
  });

  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(analysis),
      "job_match",
      resumeText,
      jobText,
    ).keywordAnalysis.matches[0].status,
    "not_evidenced",
  );
});

test("reports missing education details as missing evidence, not as a factual mismatch", () => {
  const analysis = createGeminiAnalysis({
    missingEvidence: [
      "Education details are not evident in the supplied resume text.",
    ],
    atsAssessment: {
      ...createGeminiAnalysis().atsAssessment,
      employmentEducation:
        "Project experience is identifiable; education details are not present in the extracted text.",
    },
  });

  const parsed = parseGeminiAnalysis(
    JSON.stringify(analysis),
    "job_match",
    resumeText,
    jobDescription,
  );
  assert.match(parsed.missingEvidence[0], /not evident/i);
  assert.match(parsed.atsAssessment.employmentEducation, /not present/i);
});

test("enforces the requested analysis mode and job-description requirements", () => {
  const modelAnalysis = createGeminiAnalysis();
  assert.throws(() =>
    parseGeminiAnalysis(
      JSON.stringify(modelAnalysis),
      "role_readiness",
      resumeText,
    ),
  );
  assert.throws(() =>
    parseGeminiAnalysis(JSON.stringify(modelAnalysis), "job_match", resumeText),
  );

  const readinessAnalysis = createGeminiAnalysis({
    analysisMode: "role_readiness",
    targetRole: "General CV quality",
    keywordAnalysis: {
      ...createGeminiAnalysis().keywordAnalysis,
      source: "none",
      matches: [],
    },
  });
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(readinessAnalysis),
      "role_readiness",
      resumeText,
    ).analysisMode,
    "role_readiness",
  );
});

test("validates explicit mode input and requires a job description only for job matching", () => {
  const validBase = { resumeText, email: "person@example.com" };
  assert.equal(
    AnalyzeResumeBody.safeParse({
      ...validBase,
      analysisMode: "role_readiness",
    }).success,
    true,
  );
  assert.equal(
    AnalyzeResumeBody.safeParse({ ...validBase, analysisMode: "job_match" })
      .success,
    true,
  );
  assert.equal(AnalyzeResumeBody.safeParse(validBase).success, false);
  assert.equal(
    AnalyzeResumeBody.safeParse({ ...validBase, analysisMode: "other" })
      .success,
    false,
  );

  assert.throws(
    () => prepareAnalysisRequest("job_match", " \n "),
    (error: unknown) =>
      error instanceof AnalysisInputError &&
      /Add a job description/.test(error.message),
  );
  assert.deepEqual(prepareAnalysisRequest("job_match", ` ${jobDescription} `), {
    analysisMode: "job_match",
    jobDescription,
  });
});

test("accepts GENERAL_READINESS with no target role and no job-specific keywords", () => {
  const readiness = createGeminiAnalysis({
    analysisMode: "role_readiness",
    targetRole: "General CV quality",
    keywordAnalysis: {
      source: "none",
      summary:
        "No target role was supplied, so role-specific keyword suggestions are omitted.",
      matches: [],
    },
  });

  assert.equal(
    parseGeminiAnalysis(JSON.stringify(readiness), "role_readiness", resumeText)
      .analysisMode,
    "role_readiness",
  );
});

test("accepts GENERAL_READINESS with a target role and resume-backed role keywords", () => {
  const roleReadiness = createGeminiAnalysis({
    analysisMode: "role_readiness",
    targetRole: "Frontend Developer",
    keywordAnalysis: {
      source: "role_profile",
      summary: "React is a role-relevant term supported by project evidence.",
      matches: [
        {
          term: "React",
          expectation: "role_relevant",
          status: "strong",
          evidence: [
            {
              source: "resume",
              strength: "strong",
              excerpt,
              assessment: "The project demonstrates the use of React.",
            },
          ],
        },
      ],
    },
  });

  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(roleReadiness),
      "role_readiness",
      resumeText,
      undefined,
      "Frontend Developer",
    ).analysisMode,
    "role_readiness",
  );
});

test("accepts JOB_MATCH with a valid job description and job-source keyword evidence", () => {
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(createGeminiAnalysis()),
      "job_match",
      resumeText,
      jobDescription,
    ).analysisMode,
    "job_match",
  );
});

test("derives exact job-description citations for dynamic narrative requirements", () => {
  const cases = [
    {
      description:
        "I am looking for an entry-level opportunity in Sales or Business Development where I can build my career by developing communication, negotiation, and customer relationship management skills.",
      terms: [
        "Sales",
        "Business Development",
        "communication",
        "negotiation",
        "customer relationship management",
      ],
    },
    {
      description: "Entry-level marketing assistant.",
      terms: ["marketing assistant"],
    },
    {
      description:
        "Seeking an engineer with Node.js, PostgreSQL, REST APIs, Docker, cloud deployment, authentication, database optimization, and scalable application architecture experience.",
      terms: [
        "Node.js",
        "PostgreSQL",
        "REST APIs",
        "Docker",
        "cloud deployment",
        "authentication",
        "database optimization",
        "scalable application architecture",
      ],
    },
    {
      description:
        "Responsibilities include manage client relationships, prepare reports, coordinate internal teams, monitor performance, and support business growth.",
      terms: [
        "manage client relationships",
        "prepare reports",
        "coordinate internal teams",
        "monitor performance",
        "support business growth",
      ],
    },
    {
      description:
        "Requirements: a degree in computer science, coordinate project teams, and experience with Python. Preferred: communicate with clients and prepare reports.",
      terms: [
        "degree in computer science",
        "coordinate project teams",
        "Python",
        "communicate with clients",
        "prepare reports",
      ],
    },
    {
      description:
        "Role details: cloud deployment, database optimization, and scalable application architecture. ".repeat(
          20,
        ),
      terms: ["cloud deployment", "database optimization"],
    },
  ];

  for (const { description, terms } of cases) {
    const uncitedAnalysis = createGeminiAnalysis({
      keywordAnalysis: {
        source: "job_description",
        summary: "Requirements are compared against resume evidence.",
        matches: terms.map((term) => ({
          term,
          expectation: "preferred",
          status: "not_evidenced",
          evidence: [],
        })),
      },
    });
    const parsed = parseGeminiAnalysis(
      JSON.stringify(uncitedAnalysis),
      "job_match",
      resumeText,
      description,
    );

    assert.equal(parsed.keywordAnalysis.matches.length, terms.length);
    for (const match of parsed.keywordAnalysis.matches) {
      const citation = match.evidence.find(
        (evidence) => evidence.source === "job_description",
      );
      assert.ok(citation, `Missing job-description citation for ${match.term}`);
      assert.notEqual(
        verifyEvidenceText(description, citation.excerpt),
        "unsupported",
      );
      assert.equal(match.status, "not_evidenced");
      assert.equal(
        match.evidence.some((evidence) => evidence.source === "resume"),
        false,
      );
    }
  }
});

test("extracts exact evidence across PDF-style line wrapping", () => {
  const source =
    "Manage customer rela-\ntionships and prepare accurate reports.";
  const excerpt = extractVerbatimSourceEvidence(
    source,
    "customer relationships",
  );
  assert.equal(excerpt, "customer rela-\ntionships");
  assert.equal(
    verifyEvidenceText(source, "customer relationships"),
    "formatting_normalized",
  );
});

test("does not synthesize job-description evidence for an absent keyword", () => {
  const analysis = createGeminiAnalysis({
    keywordAnalysis: {
      source: "job_description",
      summary: "The resume is compared with stated requirements.",
      matches: [
        {
          term: "Python",
          expectation: "required",
          status: "not_evidenced",
          evidence: [],
        },
      ],
    },
  });

  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(analysis),
        "job_match",
        resumeText,
        "Required: React and REST APIs.",
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      error.code === "keyword_contract" &&
      /without verifiable job-description evidence/.test(error.message),
  );
});

test("rejects a job keyword marked matched without resume evidence", () => {
  const unsupportedMatch = createGeminiAnalysis({
    keywordAnalysis: {
      source: "job_description",
      summary:
        "React is a listed requirement, but no resume evidence supports it.",
      matches: [
        {
          term: "React",
          expectation: "required",
          status: "strong",
          evidence: [
            {
              source: "job_description",
              strength: "strong",
              excerpt: jobDescriptionExcerpt,
              assessment: "The job description lists React as a requirement.",
            },
          ],
        },
      ],
    },
  });

  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(unsupportedMatch),
        "job_match",
        resumeText,
        jobDescription,
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      /without supporting resume evidence/.test(error.message),
  );
});

test("rejects general keyword output in job-match mode and job-match output in general mode", () => {
  const generalKeywordResult = createGeminiAnalysis({
    analysisMode: "job_match",
    keywordAnalysis: {
      source: "role_profile",
      summary: "Role-specific terminology is supported.",
      matches: [
        {
          term: "React",
          expectation: "role_relevant",
          status: "strong",
          evidence: [
            {
              source: "resume",
              strength: "strong",
              excerpt,
              assessment: "The resume describes a React project.",
            },
          ],
        },
      ],
    },
  });
  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(generalKeywordResult),
        "job_match",
        resumeText,
        jobDescription,
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError && error.code === "mode_mismatch",
  );

  const jobKeywordResult = createGeminiAnalysis({
    analysisMode: "role_readiness",
    keywordAnalysis: {
      ...createGeminiAnalysis().keywordAnalysis,
      source: "job_description",
    },
  });
  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(jobKeywordResult),
        "role_readiness",
        resumeText,
        undefined,
        "Frontend Developer",
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError && error.code === "mode_mismatch",
  );
});

test("rejects a Gemini top-level analysisMode that conflicts with the request", () => {
  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(createGeminiAnalysis()),
        "role_readiness",
        resumeText,
        undefined,
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError && error.code === "mode_mismatch",
  );
});

test("rejects missing keyword fields but accepts empty keyword arrays for either mode", () => {
  const incomplete = JSON.parse(
    JSON.stringify(createGeminiAnalysis()),
  ) as Record<string, unknown>;
  delete (incomplete.keywordAnalysis as Record<string, unknown>).matches;
  assert.throws(
    () =>
      parseGeminiAnalysis(
        JSON.stringify(incomplete),
        "job_match",
        resumeText,
        jobDescription,
      ),
    (error: unknown) =>
      error instanceof AnalysisOutputError &&
      /incomplete or invalid/.test(error.message),
  );

  const emptyJobMatch = createGeminiAnalysis({
    keywordAnalysis: {
      source: "job_description",
      summary: "No concise keywords could be identified.",
      matches: [],
    },
  });
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(emptyJobMatch),
      "job_match",
      resumeText,
      jobDescription,
    ).keywordAnalysis.matches.length,
    0,
  );

  const emptyReadiness = createGeminiAnalysis({
    analysisMode: "role_readiness",
    keywordAnalysis: {
      source: "none",
      summary: "No target role was supplied.",
      matches: [],
    },
  });
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(emptyReadiness),
      "role_readiness",
      resumeText,
    ).keywordAnalysis.matches.length,
    0,
  );
});

test("keeps the selected mode when switching from job match to general readiness", () => {
  const switched = prepareAnalysisRequest("role_readiness", jobDescription);
  assert.deepEqual(switched, {
    analysisMode: "role_readiness",
    jobDescription: undefined,
  });
  const result = createGeminiAnalysis({
    analysisMode: "role_readiness",
    keywordAnalysis: {
      source: "none",
      summary: "General CV review.",
      matches: [],
    },
  });
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(result),
      switched.analysisMode,
      resumeText,
      switched.jobDescription,
    ).analysisMode,
    "role_readiness",
  );
});

test("keeps the selected mode when switching from general readiness to job match", () => {
  const switched = prepareAnalysisRequest("job_match", jobDescription);
  assert.deepEqual(switched, { analysisMode: "job_match", jobDescription });
  assert.equal(
    parseGeminiAnalysis(
      JSON.stringify(createGeminiAnalysis()),
      switched.analysisMode,
      resumeText,
      switched.jobDescription,
    ).analysisMode,
    "job_match",
  );
});

test("repeated requests use their own mode and do not retain mode or job-description state", () => {
  const first = prepareAnalysisRequest("job_match", jobDescription);
  const second = prepareAnalysisRequest("role_readiness", jobDescription);
  const third = prepareAnalysisRequest("job_match", jobDescription);
  assert.deepEqual(
    [first.analysisMode, second.analysisMode, third.analysisMode],
    ["job_match", "role_readiness", "job_match"],
  );
  assert.equal(second.jobDescription, undefined);
  assert.equal(first.jobDescription, jobDescription);
  assert.equal(third.jobDescription, jobDescription);
});

test("retries one conflicting secondary Gemini model with the same authoritative mode, then rejects conflict", async () => {
  const attempts: Array<[string, boolean]> = [];
  await assert.rejects(
    runGeminiModelCandidates(
      ["first-model", "second-model"],
      async (model, modeRetry) => {
        attempts.push([model, modeRetry]);
        if (model === "first-model")
          throw new GeminiProviderError(503, "temporarily unavailable");
        throw new GeminiProviderError(
          502,
          "Gemini returned an analysis mode that does not match the request.",
          true,
        );
      },
    ),
    (error: unknown) =>
      error instanceof GeminiProviderError && error.modeMismatch,
  );
  assert.deepEqual(attempts, [
    ["first-model", false],
    ["second-model", false],
    ["second-model", true],
  ]);
});

test("uses another configured Gemini model after one model is unavailable", async () => {
  const attempts: string[] = [];
  const result = await runGeminiModelCandidates(
    ["first-model", "second-model"],
    async (model) => {
      attempts.push(model);
      if (model === "first-model")
        throw new GeminiProviderError(503, "temporarily unavailable");
      return "valid structured analysis";
    },
  );

  assert.equal(result, "valid structured analysis");
  assert.deepEqual(attempts, ["first-model", "second-model"]);
});

test("preserves fallback across all four configured Gemini model slots", async () => {
  const configuredModels = [
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
  ];
  const attempts: string[] = [];
  const result = await runGeminiModelCandidates(
    configuredModels,
    async (model) => {
      attempts.push(model);
      if (model !== configuredModels[3]) {
        throw new GeminiProviderError(503, "temporarily unavailable");
      }
      return "valid structured analysis";
    },
  );

  assert.equal(result, "valid structured analysis");
  assert.deepEqual(attempts, configuredModels);
});

test("continues model fallback after one failed targeted evidence repair", async () => {
  const attempts: string[] = [];
  const result = await runGeminiModelCandidates(
    ["gemini-primary", "gemini-fallback"],
    async (model) => {
      attempts.push(model);
      if (model === "gemini-primary") {
        throw new GeminiProviderError(
          502,
          "Targeted evidence repair failed.",
          false,
          { model, evidenceRepairAttempted: true, tryNextModel: true },
        );
      }
      return "validated fallback analysis";
    },
  );

  assert.equal(result, "validated fallback analysis");
  assert.deepEqual(attempts, ["gemini-primary", "gemini-fallback"]);
});

test("preserves extracted section boundaries and reports safe truncation", () => {
  assert.equal(
    normalizeResumeText("Experience:\r\n  Built APIs  \r\n\r\nEducation: BSc"),
    "Experience:\nBuilt APIs\n\nEducation: BSc",
  );
  assert.deepEqual(truncateAtTextBoundary("alpha bravo charlie delta", 12), {
    text: "alpha bravo",
    truncated: true,
  });
  assert.deepEqual(truncateAtTextBoundary("short text", 20), {
    text: "short text",
    truncated: false,
  });
  assert.equal(isReadableResumeText(""), false);
  assert.equal(
    isReadableResumeText(
      "//////////////////////////////????????????????????????????",
    ),
    false,
  );
  assert.equal(isReadableResumeText(resumeText), true);

  const longResume = `${"Experience built APIs and supported customer teams.\n\n".repeat(2000)}Education: BSc`;
  const truncated = truncateAtTextBoundary(
    normalizeResumeText(longResume),
    60000,
  );
  assert.equal(truncated.truncated, true);
  assert.ok(truncated.text.length <= 60000);
  assert.ok(!truncated.text.endsWith("Experience built APIs and supported"));
});

test("adds explicit limitations for general assessments and truncated resumes", () => {
  const response = buildAnalysisResponse(
    createGeminiAnalysis({
      analysisMode: "role_readiness",
      keywordAnalysis: {
        ...createGeminiAnalysis().keywordAnalysis,
        source: "none",
        matches: [],
      },
    }),
    {
      analysisMode: "role_readiness",
      targetRole: "General CV quality",
      inputTruncated: true,
    },
  );

  assert.equal(response.analysisMode, "role_readiness");
  assert.equal(response.targetRole, "General CV quality");
  assert.equal(response.inputTruncated, true);
  assert.ok(
    response.limitations.some((item) =>
      item.includes("No job description was supplied"),
    ),
  );
  assert.ok(
    response.limitations.some((item) =>
      item.includes("only its beginning was analyzed"),
    ),
  );
});
