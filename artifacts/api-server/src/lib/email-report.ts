import type { AnalysisMode, ResumeAnalysis } from "@workspace/api-zod";

type ResumeEmailData = Pick<ResumeAnalysis, "overallScore" | "analysisMode"> &
  Partial<
    Pick<
      ResumeAnalysis,
      | "targetRole"
      | "scoreBreakdown"
      | "strengths"
      | "criticalIssues"
      | "missingEvidence"
      | "recommendations"
      | "keywordAnalysis"
    >
  >;

type EmailContent = {
  subject: string;
  text: string;
  html: string;
};

type AppsScriptOptions = {
  scriptUrl?: string;
  sharedSecret?: string;
  fetcher?: typeof fetch;
};

const EMAIL_SUBJECT = "Your Resume Analyzer review is ready";
const MAX_FINDING_WORDS = 18;
const MAX_ACTION_WORDS = 28;

const SCORE_DIMENSION_LABELS: Record<
  ResumeAnalysis["scoreBreakdown"][number]["dimension"],
  string
> = {
  role_job_alignment: "Role / job alignment",
  relevant_skills: "Relevant skills",
  achievements_impact: "Achievements and impact",
  experience_education_fit: "Experience and education",
  clarity_organization: "Clarity and organization",
  ats_readability_keyword_coverage: "ATS readability and keywords",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function compactText(value: string, maxWords: number): string {
  return value
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .slice(0, maxWords)
    .join(" ");
}

function takeFindings(
  items: string[] | undefined,
  fallback: string,
  limit = 3,
): string[] {
  const findings = (items ?? [])
    .map((item) => compactText(item, MAX_FINDING_WORDS))
    .filter(Boolean)
    .slice(0, limit);

  return findings.length ? findings : [fallback];
}

function takeImprovements(analysis: ResumeEmailData): string[] {
  const recommendations = (analysis.recommendations ?? []).map((item) => {
    const issue = item.issue.trim();
    const action = item.improvement.trim();
    return issue && action ? `${issue}: ${action}` : issue || action;
  });
  const allItems = [
    ...(analysis.criticalIssues ?? []),
    ...recommendations,
    ...(analysis.missingEvidence ?? []),
  ];
  const seen = new Set<string>();
  const unique = allItems.filter((item) => {
    const normalized = compactText(item, MAX_FINDING_WORDS).toLocaleLowerCase();
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });

  return takeFindings(
    unique,
    "No specific improvement areas were identified in this review.",
    3,
  );
}

function getScoreSnapshot(analysis: ResumeEmailData): string[] {
  return (analysis.scoreBreakdown ?? []).map(
    (item) => `${SCORE_DIMENSION_LABELS[item.dimension]}: ${item.score}/100`,
  );
}

function getNextSteps(analysis: ResumeEmailData): string[] {
  const steps = (analysis.recommendations ?? [])
    .map((item) => {
      const action = item.improvement.trim();
      const reason = item.whyItMatters.trim();
      return action
        ? compactText(
            reason ? `${action} Why it matters: ${reason}` : action,
            MAX_ACTION_WORDS,
          )
        : "";
    })
    .filter(Boolean)
    .slice(0, 2);

  return steps.length
    ? steps
    : [
        "Review the priority areas above and update only details you can verify from your experience.",
      ];
}

function getTargetRole(analysis: ResumeEmailData): string | undefined {
  const targetRole = analysis.targetRole?.trim();
  if (!targetRole || targetRole.toLocaleLowerCase() === "general cv quality") {
    return undefined;
  }
  return compactText(targetRole, 8);
}

function getModeLabel(mode: AnalysisMode): string {
  return mode === "job_match" ? "Job Match" : "General Readiness";
}

function getIntro(modeLabel: string, targetRole?: string): string {
  const review = targetRole
    ? `${modeLabel.toLowerCase()} review for ${targetRole}`
    : `${modeLabel.toLowerCase()} review`;
  return `Your ${review} is ready. Here are the clearest strengths and the first areas to focus on.`;
}

function buildEmailText(
  analysis: ResumeEmailData,
  scoreSnapshot: string[],
  strengths: string[],
  improvements: string[],
  nextSteps: string[],
): string {
  const modeLabel = getModeLabel(analysis.analysisMode);
  const targetRole = getTargetRole(analysis);
  const keywordSummary = compactText(
    analysis.keywordAnalysis?.summary ?? "",
    24,
  );
  const keywordHeading =
    analysis.analysisMode === "job_match"
      ? "Job-description matching results"
      : "Keyword suggestions";
  const keywordNote =
    analysis.analysisMode === "job_match"
      ? "These results compare the supplied posting with resume evidence."
      : "These are suggestions, not matches to a specific job posting.";
  const intro = getIntro(modeLabel, targetRole);

  return [
    "Hello,",
    "",
    intro,
    "",
    `Overall score: ${analysis.overallScore}/100`,
    `Analysis mode: ${modeLabel}`,
    ...(targetRole ? [`Target role: ${targetRole}`] : []),
    "",
    "Score snapshot",
    ...(scoreSnapshot.length
      ? scoreSnapshot.map((item) => `- ${item}`)
      : ["No dimension-level scores were provided."]),
    "",
    "Top strengths",
    ...strengths.map((item) => `- ${item}`),
    "",
    "Priority improvement areas",
    ...improvements.map((item) => `- ${item}`),
    "",
    `${keywordHeading}: ${keywordSummary || "No keyword summary was provided."}`,
    keywordNote,
    "",
    "Recommended next steps",
    ...nextSteps.map((item) => `- ${item}`),
    "",
    "Interpretation: scores reflect evidence visible in the submitted text. Missing evidence does not prove a skill is absent; add verified examples before drawing conclusions.",
    "",
    "Use this review as coaching guidance, not as a hiring decision. The text-based analysis may not capture complex PDF layout or reading order.",
    "",
    "Resume Analyzer",
  ].join("\n");
}

export function buildResumeAnalysisEmail(
  analysis: ResumeEmailData,
): EmailContent {
  const modeLabel = getModeLabel(analysis.analysisMode);
  const targetRole = getTargetRole(analysis);
  const strengths = takeFindings(
    analysis.strengths,
    "No specific strengths were returned in this analysis.",
  );
  const improvements = takeImprovements(analysis);
  const scoreSnapshot = getScoreSnapshot(analysis);
  const nextSteps = getNextSteps(analysis);
  const keywordSummary = compactText(
    analysis.keywordAnalysis?.summary ?? "",
    24,
  );
  const keywordHeading =
    analysis.analysisMode === "job_match"
      ? "Job-description matching results"
      : "Keyword suggestions";
  const keywordNote =
    analysis.analysisMode === "job_match"
      ? "These results compare the supplied posting with resume evidence."
      : "These are suggestions, not matches to a specific job posting.";
  const intro = escapeHtml(getIntro(modeLabel, targetRole));

  const strengthsHtml = strengths
    .map(
      (item) =>
        `<li style="padding:0 0 8px 2px;color:#243247;line-height:1.5">${escapeHtml(item)}</li>`,
    )
    .join("");
  const improvementsHtml = improvements
    .map(
      (item) =>
        `<li style="padding:0 0 8px 2px;color:#243247;line-height:1.5">${escapeHtml(item)}</li>`,
    )
    .join("");
  const scoreSnapshotHtml = scoreSnapshot.length
    ? scoreSnapshot
        .map(
          (item) =>
            `<li style="padding:0 0 6px 2px;color:#243247;line-height:1.45">${escapeHtml(item)}</li>`,
        )
        .join("")
    : '<li style="padding:0 0 6px 2px;color:#718096;line-height:1.45">No dimension-level scores were provided.</li>';
  const nextStepsHtml = nextSteps
    .map(
      (item) =>
        `<li style="padding:0 0 8px 2px;color:#243247;line-height:1.5">${escapeHtml(item)}</li>`,
    )
    .join("");
  const targetRoleHtml = targetRole
    ? `<tr><td style="padding:0 0 8px;color:#425168;font-size:14px"><strong style="color:#172033">Target role:</strong> ${escapeHtml(targetRole)}</td></tr>`
    : "";
  const keywordSummaryHtml = escapeHtml(
    keywordSummary || "No keyword summary was provided.",
  );

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${EMAIL_SUBJECT}</title>
  </head>
  <body style="margin:0;padding:0;background:#f5f7fb;color:#172033;font-family:Arial,Helvetica,sans-serif">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background:#f5f7fb">
      <tr>
        <td align="center" style="padding:24px 12px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:620px;background:#ffffff;border:1px solid #e3e8f1;border-radius:14px;overflow:hidden">
            <tr>
              <td style="padding:24px 28px;background:#172033;color:#ffffff">
                <p style="margin:0 0 8px;color:#a6e8d4;font-size:12px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase">Resume Analyzer</p>
                <h1 style="margin:0;font-size:24px;line-height:1.25">Your resume review is ready</h1>
                <p style="margin:8px 0 0;color:#c8d1df;font-size:13px">clearpath / career clarity, without the noise</p>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 28px">
                <p style="margin:0 0 16px;font-size:15px;line-height:1.55">Hello,</p>
                <p style="margin:0 0 20px;color:#425168;font-size:15px;line-height:1.55">${intro}</p>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;padding:16px;background:#e7f8f1;border-radius:10px">
                  <tr><td style="padding:0 0 6px;color:#287b63;font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">Overall score</td></tr>
                  <tr><td style="padding:0 0 10px;color:#172033;font-size:30px;font-weight:bold">${analysis.overallScore}<span style="color:#718096;font-size:16px;font-weight:normal"> / 100</span></td></tr>
                  <tr><td style="padding:0 0 8px;color:#425168;font-size:14px"><strong style="color:#172033">Analysis mode:</strong> ${modeLabel}</td></tr>
                  ${targetRoleHtml}
                </table>
                <h2 style="margin:0 0 10px;color:#172033;font-size:17px">Score snapshot</h2>
                <ul style="margin:0 0 20px;padding-left:20px">${scoreSnapshotHtml}</ul>
                <h2 style="margin:0 0 10px;color:#172033;font-size:17px">Top strengths</h2>
                <ul style="margin:0 0 20px;padding-left:20px">${strengthsHtml}</ul>
                <h2 style="margin:0 0 10px;color:#172033;font-size:17px">Priority improvement areas</h2>
                <ul style="margin:0 0 20px;padding-left:20px">${improvementsHtml}</ul>
                <div style="margin:0 0 20px;padding:14px 16px;background:#f5f7fb;border-left:3px solid #287b63;border-radius:4px">
                  <h2 style="margin:0 0 6px;color:#172033;font-size:15px">${keywordHeading}</h2>
                  <p style="margin:0 0 6px;color:#243247;font-size:14px;line-height:1.5">${keywordSummaryHtml}</p>
                  <p style="margin:0;color:#718096;font-size:12px;line-height:1.45">${keywordNote}</p>
                </div>
                <h2 style="margin:0 0 10px;color:#172033;font-size:17px">Recommended next steps</h2>
                <ul style="margin:0 0 20px;padding-left:20px">${nextStepsHtml}</ul>
                <p style="margin:0 0 12px;color:#425168;font-size:13px;line-height:1.55"><strong style="color:#172033">Interpretation:</strong> Scores reflect evidence visible in the submitted text. Missing evidence does not prove a skill is absent; add verified examples before drawing conclusions.</p>
                <p style="margin:0;padding-top:14px;border-top:1px solid #e3e8f1;color:#718096;font-size:12px;line-height:1.5">Generated by Resume Analyzer. Use this review as coaching guidance, not as a hiring decision.</p>
                <p style="margin:8px 0 0;color:#718096;font-size:12px;line-height:1.5">The text-based analysis may not capture complex PDF layout or reading order.</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return {
    subject: EMAIL_SUBJECT,
    text: buildEmailText(
      analysis,
      scoreSnapshot,
      strengths,
      improvements,
      nextSteps,
    ),
    html,
  };
}

export async function sendResumeAnalysisEmail(
  to: string,
  analysis: ResumeEmailData,
  options: AppsScriptOptions = {},
): Promise<boolean> {
  const scriptUrl = (
    options.scriptUrl ?? process.env.GAS_EMAIL_WEB_APP_URL
  )?.trim();
  const sharedSecret = (
    options.sharedSecret ?? process.env.GAS_EMAIL_SHARED_SECRET
  )?.trim();

  if (!scriptUrl) {
    throw new Error(
      "GAS_EMAIL_WEB_APP_URL is missing from the backend .env file.",
    );
  }
  if (!sharedSecret) {
    throw new Error(
      "GAS_EMAIL_SHARED_SECRET is missing from the backend .env file.",
    );
  }
  if (
    !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec(?:\?.*)?$/.test(
      scriptUrl,
    )
  ) {
    throw new Error(
      "GAS_EMAIL_WEB_APP_URL must be the deployed Google Apps Script web app URL ending in /exec.",
    );
  }

  const email = buildResumeAnalysisEmail(analysis);
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(scriptUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        secret: sharedSecret,
        to,
        ...email,
      }),
      redirect: "follow",
    });
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "Unknown network error";
    throw new Error(
      `Could not reach the Google Apps Script email service: ${detail}`,
    );
  }

  if (!response.ok) {
    throw new Error(
      `Google Apps Script returned HTTP ${response.status}. Check the web app deployment and access settings.`,
    );
  }

  let result: { ok?: boolean; error?: string; message?: string };
  try {
    result = (await response.json()) as {
      ok?: boolean;
      error?: string;
      message?: string;
    };
  } catch {
    throw new Error(
      "Google Apps Script did not return JSON. Check that the deployed web app URL is correct and publicly accessible.",
    );
  }

  if (result.ok !== true) {
    throw new Error(
      result.error ||
        "Google Apps Script could not confirm that Gmail accepted the report.",
    );
  }

  return true;
}
