import assert from "node:assert/strict";
import test from "node:test";
import type { ResumeAnalysis } from "@workspace/api-zod";
import {
  buildResumeAnalysisEmail,
  sendResumeAnalysisEmail,
} from "./email-report";

type EmailAnalysis = Parameters<typeof buildResumeAnalysisEmail>[0];

function createJobMatchAnalysis(
  overrides: Partial<EmailAnalysis> = {},
): EmailAnalysis {
  const scoreDimensions: ResumeAnalysis["scoreBreakdown"][number]["dimension"][] =
    [
      "role_job_alignment",
      "relevant_skills",
      "achievements_impact",
      "experience_education_fit",
      "clarity_organization",
      "ats_readability_keyword_coverage",
    ];
  return {
    overallScore: 82,
    analysisMode: "job_match",
    targetRole: "Senior Backend Engineer",
    scoreBreakdown: scoreDimensions.map((dimension, index) => ({
      dimension,
      weight: 15,
      score: [88, 82, 91, 78, 74, 80][index],
      weightedContribution: 12,
      explanation: "A brief score explanation.",
      evidence: [],
      gaps: [],
      recommendations: [],
    })),
    strengths: [
      "Delivered a multi-region API that improved median response time by 35 percent across three customer-facing services.",
      "Designed monitoring dashboards and incident procedures that reduced unresolved production alerts during weekly releases.",
      "Collaborated with product and security teams to ship audited payment workflows on schedule.",
      "Introduced automated checks that reduced deployment regressions for several high-traffic applications.",
    ],
    criticalIssues: [
      "Document deployment ownership and measurable operational outcomes for the systems you delivered.",
    ],
    missingEvidence: [
      "Cloud infrastructure experience is not evident in the supplied resume text.",
    ],
    recommendations: [
      {
        priority: "high",
        issue: "Clarify database scale",
        whyItMatters: "The role asks for experience with high-volume systems.",
        section: "Experience",
        improvement:
          "Add verified workload or throughput details to the backend experience section.",
      },
    ],
    keywordAnalysis: {
      source: "job_description",
      summary:
        "Several required backend terms are supported; cloud ownership needs clearer resume evidence.",
      matches: [],
    },
    ...overrides,
  };
}

test("builds a concise job-match email with prioritized findings and mode-specific keywords", () => {
  const email = buildResumeAnalysisEmail(createJobMatchAnalysis());
  const wordCount = email.text.trim().split(/\s+/).length;

  assert.equal(email.subject, "Your Resume Analyzer review is ready");
  assert.match(email.text, /Analysis mode: Job Match/);
  assert.match(email.text, /Target role: Senior Backend Engineer/);
  assert.match(email.text, /Job-description matching results:/);
  assert.match(email.html, /Job-description matching results/);
  assert.match(email.text, /Score snapshot/);
  assert.match(email.text, /ATS readability and keywords: 80\/100/);
  assert.match(email.text, /Recommended next steps/);
  assert.match(email.text, /Why it matters:/);
  assert.match(email.text, /complex PDF layout or reading order/);
  assert.match(email.html, /Senior Backend Engineer/);
  assert.equal((email.text.match(/^- /gm) ?? []).length, 13);
  assert.ok(
    wordCount >= 250 && wordCount <= 400,
    `Expected 250–400 words, received ${wordCount}.`,
  );
});

test("describes general-readiness keywords as suggestions, not job matches", () => {
  const email = buildResumeAnalysisEmail(
    createJobMatchAnalysis({
      analysisMode: "role_readiness",
      targetRole: "Product Designer",
      keywordAnalysis: {
        source: "role_profile",
        summary:
          "Consider adding common product design terminology where it reflects your real experience.",
        matches: [],
      },
    }),
  );

  assert.match(email.text, /Analysis mode: General Readiness/);
  assert.match(email.text, /Keyword suggestions:/);
  assert.match(email.text, /not matches to a specific job posting/);
  assert.match(email.html, /Keyword suggestions/);
  assert.doesNotMatch(email.html, /Job-description matching results/);
});

test("handles missing optional email fields without inventing a role or findings", () => {
  const email = buildResumeAnalysisEmail({
    overallScore: 0,
    analysisMode: "role_readiness",
  });

  assert.doesNotMatch(email.text, /Target role:/);
  assert.match(email.text, /No specific strengths were returned/);
  assert.match(email.text, /No specific improvement areas were identified/);
  assert.match(email.text, /No keyword summary was provided/);
  assert.match(email.text, /No dimension-level scores were provided/);
  assert.match(email.text, /Review the priority areas above/);
  assert.match(email.html, /Overall score/);
});

test("escapes all dynamic HTML content", () => {
  const email = buildResumeAnalysisEmail(
    createJobMatchAnalysis({
      targetRole: "<img src=x onerror=alert(1)>",
      strengths: ["Built <script>alert('unsafe')</script> & shipped it"],
      keywordAnalysis: {
        source: "job_description",
        summary: "<svg onload=alert(1)> & reviewed",
        matches: [],
      },
    }),
  );

  assert.match(email.html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(
    email.html,
    /&lt;script&gt;alert\(&#039;unsafe&#039;\)&lt;\/script&gt; &amp; shipped it/,
  );
  assert.match(email.html, /&lt;svg onload=alert\(1\)&gt; &amp; reviewed/);
  assert.doesNotMatch(email.html, /<script>|<svg|<img src=x/);
});

test("generates responsive, structured HTML and a plain-text fallback", () => {
  const email = buildResumeAnalysisEmail(createJobMatchAnalysis());

  assert.match(email.html, /<!doctype html>/i);
  assert.match(email.html, /name="viewport"/);
  assert.match(email.html, /role="presentation"/);
  assert.match(email.html, /max-width:620px/);
  assert.match(email.html, /Top strengths/);
  assert.match(email.html, /Priority improvement areas/);
  assert.match(email.html, /Recommended next steps/);
  assert.match(email.text, /^Hello,/);
  assert.doesNotMatch(email.html, /href=/);
});

test("sends the concise HTML and text through the existing Apps Script payload", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;

  const sent = await sendResumeAnalysisEmail(
    "person@example.com",
    createJobMatchAnalysis(),
    {
      scriptUrl: "https://script.google.com/macros/s/test-deployment/exec",
      sharedSecret: "test-secret",
      fetcher: async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );

  assert.equal(sent, true);
  assert.equal(
    capturedUrl,
    "https://script.google.com/macros/s/test-deployment/exec",
  );
  assert.equal(capturedInit?.method, "POST");
  assert.equal(
    (capturedInit?.headers as Record<string, string>)["Content-Type"],
    "text/plain;charset=utf-8",
  );
  const payload = JSON.parse(String(capturedInit?.body)) as Record<
    string,
    unknown
  >;
  assert.deepEqual(Object.keys(payload).sort(), [
    "html",
    "secret",
    "subject",
    "text",
    "to",
  ]);
  assert.equal(payload.to, "person@example.com");
  assert.equal(payload.secret, "test-secret");
  assert.match(String(payload.html), /Your resume review is ready/);
  assert.match(String(payload.text), /Overall score: 82\/100/);
});
