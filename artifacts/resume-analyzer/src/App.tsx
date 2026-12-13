import {
  type ChangeEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  useAnalyzeResume,
  type AnalysisMode,
  type ResumeAnalysis,
} from "@workspace/api-client-react";
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  FileText,
  Lightbulb,
  Mail,
  RotateCcw,
  Sparkles,
  Target,
  Upload,
  X,
} from "lucide-react";
import { ErrorBoundary } from "@/components/error-boundary";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import {
  Link,
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from "wouter";

const queryClient = new QueryClient();
const ANALYSIS_STORAGE_KEY = "resume-analyzer-latest-analysis";
const INPUT_STORAGE_KEY = "resume-analyzer-latest-input";
const MAX_RESUME_TEXT_CHARS = 100000;
const MAX_ANALYSIS_RESUME_CHARS = 60000;
const MAX_JOB_DESCRIPTION_CHARS = 20000;

type SavedInput = {
  email: string;
  analysisMode: AnalysisMode;
  role: string;
  customRole: string;
  jobDescription?: string;
  fileName?: string;
};

function isCurrentAnalysis(value: unknown): value is ResumeAnalysis {
  if (typeof value !== "object" || value === null) return false;
  const analysis = value as Record<string, unknown>;
  return (
    typeof analysis.overallScore === "number" &&
    (analysis.analysisMode === "role_readiness" ||
      analysis.analysisMode === "job_match") &&
    typeof analysis.targetRole === "string" &&
    Array.isArray(analysis.scoreBreakdown) &&
    Array.isArray(analysis.recommendations) &&
    Array.isArray(analysis.evidence) &&
    typeof analysis.atsAssessment === "object" &&
    analysis.atsAssessment !== null
  );
}

const roles = [
  "General CV quality (no target role)",
  "Backend Developer",
  "Frontend Developer",
  "HR / Human Resources",
  "Other / custom",
];

const dimensionLabels: Record<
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

GlobalWorkerOptions.workerSrc = workerUrl;

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\u0000/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isReadableResumeText(text: string): boolean {
  const normalized = normalizeExtractedText(text);
  const nonWhitespace = normalized.replace(/\s/g, "");
  const meaningfulCharacters = normalized.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return (
    normalized.length >= 50 &&
    meaningfulCharacters >= 30 &&
    nonWhitespace.length > 0 &&
    meaningfulCharacters / nonWhitespace.length >= 0.35
  );
}

function truncateAtTextBoundary(
  text: string,
  limit: number,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const prefix = text.slice(0, limit);
  const boundary = Math.max(prefix.lastIndexOf("\n"), prefix.lastIndexOf(" "));
  const safeEnd = boundary >= limit * 0.8 ? boundary : limit;
  return { text: prefix.slice(0, safeEnd).trimEnd(), truncated: true };
}

function BrandMark() {
  return (
    <Link href="/" className="brand-mark" data-testid="link-home">
      <span className="brand-mark-icon" aria-hidden="true">
        <Sparkles size={17} strokeWidth={2.5} />
      </span>
      <span className="brand-name">clearpath</span>
    </Link>
  );
}

function TopBar({ compact = false }: { compact?: boolean }) {
  return (
    <header className={`top-bar ${compact ? "top-bar-compact" : ""}`}>
      <BrandMark />
      <div className="top-bar-note">
        <span className="status-dot" aria-hidden="true" />
        <span>Private by design</span>
      </div>
    </header>
  );
}

function PageIntro() {
  return (
    <section className="intro-block fade-up">
      <p className="eyebrow">
        <span className="eyebrow-line" /> YOUR NEXT STEP, MADE CLEAR
      </p>
      <h1 className="display-font intro-title">
        A better read
        <br />
        <em>on your resume.</em>
      </h1>
      <p className="intro-copy">
        Upload your resume and get an honest, useful plan for the role you want
        next. No mystery score. Just clear signals and practical momentum.
      </p>
      <div className="trust-row" aria-label="What to expect">
        <span>
          <Check size={14} /> Honest feedback
        </span>
        <span>
          <Check size={14} /> Role-aware review
        </span>
        <span>
          <Check size={14} /> Sent to your inbox
        </span>
      </div>
    </section>
  );
}

function FileDropzone({
  file,
  isReading,
  error,
  onFile,
  onClear,
}: {
  file: File | null;
  isReading: boolean;
  error: string;
  onFile: (file: File) => void;
  onClear: () => void;
}) {
  const [isDragging, setIsDragging] = useState(false);

  const handleInput = (event: ChangeEvent<HTMLInputElement>) => {
    const nextFile = event.target.files?.[0];
    if (nextFile) onFile(nextFile);
    event.target.value = "";
  };
  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const nextFile = event.dataTransfer.files?.[0];
    if (nextFile) onFile(nextFile);
  };

  return (
    <div className="field-block">
      <div className="field-heading">
        <label className="field-label" htmlFor="resume-file">
          01 <span>Resume PDF</span>
        </label>
        <span className="field-hint">Required</span>
      </div>
      {!file ? (
        <label
          htmlFor="resume-file"
          className={`dropzone ${isDragging ? "dropzone-dragging" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          data-testid="dropzone-resume"
        >
          <input
            id="resume-file"
            type="file"
            accept=".pdf,application/pdf"
            onChange={handleInput}
            data-testid="input-resume-file"
          />
          <span className="dropzone-icon">
            <Upload size={20} />
          </span>
          <span className="dropzone-title">
            {isDragging ? "Drop it here" : "Choose a PDF or drag it here"}
          </span>
          <span className="dropzone-subtitle">
            We read the text in your browser before sending it for review.
          </span>
          <span className="dropzone-format">PDF only · up to 10 MB</span>
        </label>
      ) : (
        <div className="file-selected" data-testid="status-file-selected">
          <span className="file-selected-icon">
            <FileText size={20} />
          </span>
          <span className="file-meta">
            <strong data-testid="text-file-name">{file.name}</strong>
            <small>
              {isReading
                ? "Reading resume text…"
                : `${(file.size / 1024).toFixed(0)} KB · Ready to review`}
            </small>
          </span>
          <button
            type="button"
            className="icon-button"
            onClick={onClear}
            aria-label="Remove resume"
            data-testid="button-remove-resume"
          >
            <X size={18} />
          </button>
        </div>
      )}
      {error && (
        <p className="field-error" data-testid="error-resume">
          <CircleAlert size={15} /> {error}
        </p>
      )}
    </div>
  );
}

async function extractTextInBrowser(nextFile: File): Promise<string> {
  const bytes = new Uint8Array(await nextFile.arrayBuffer());
  const pdf = await getDocument({ data: bytes }).promise;
  try {
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pageTexts.push(
        content.items
          .map((item) =>
            "str" in item ? `${item.str}${item.hasEOL ? "\n" : " "}` : "",
          )
          .join(""),
      );
    }
    return normalizeExtractedText(pageTexts.join("\n\n"));
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
}

async function extractTextOnServer(nextFile: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", nextFile);
  const response = await fetch("/api/resume/extract", {
    method: "POST",
    body: formData,
  });
  const payload = (await response.json().catch(() => null)) as {
    text?: string;
    error?: string;
  } | null;
  if (!response.ok) {
    throw new Error(
      payload?.error || `PDF extraction failed with status ${response.status}.`,
    );
  }
  return normalizeExtractedText(payload?.text ?? "");
}

function getApiErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof (data as { error?: unknown }).error === "string"
    ) {
      return (data as { error: string }).error;
    }
  }
  return error instanceof Error
    ? error.message
    : "Something interrupted the review. Please try again.";
}

function Home() {
  const [, setLocation] = useLocation();
  const analyzeResume = useAnalyzeResume();
  const [file, setFile] = useState<File | null>(null);
  const [resumeText, setResumeText] = useState("");
  const [email, setEmail] = useState("");
  const [analysisMode, setAnalysisMode] =
    useState<AnalysisMode>("role_readiness");
  const [role, setRole] = useState("");
  const [customRole, setCustomRole] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [resumeTextTruncated, setResumeTextTruncated] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState("");

  const handleFile = async (nextFile: File) => {
    setSubmitError("");
    setFieldErrors((current) => ({ ...current, resume: "" }));
    if (
      nextFile.type !== "application/pdf" &&
      !nextFile.name.toLowerCase().endsWith(".pdf")
    ) {
      setFile(null);
      setResumeText("");
      setResumeTextTruncated(false);
      setFieldErrors((current) => ({
        ...current,
        resume: "Please choose a PDF resume.",
      }));
      return;
    }
    if (nextFile.size > 10 * 1024 * 1024) {
      setFieldErrors((current) => ({
        ...current,
        resume: "That file is over 10 MB. Try a smaller PDF.",
      }));
      return;
    }
    setFile(nextFile);
    setResumeText("");
    setResumeTextTruncated(false);
    setIsReading(true);
    try {
      let text = "";
      let browserError: unknown = null;

      try {
        text = await extractTextInBrowser(nextFile);
      } catch (err) {
        browserError = err;
        console.warn(
          "Browser PDF extraction failed, falling back to server extraction:",
          err,
        );
      }

      if (!isReadableResumeText(text)) {
        try {
          const serverText = await extractTextOnServer(nextFile);
          if (
            isReadableResumeText(serverText) &&
            (!isReadableResumeText(text) || serverText.length > text.length)
          ) {
            text = serverText;
          }
        } catch (serverErr) {
          if (browserError || !isReadableResumeText(text)) throw serverErr;
        }
      }

      const boundedText = truncateAtTextBoundary(text, MAX_RESUME_TEXT_CHARS);
      setResumeText(boundedText.text);
      setResumeTextTruncated(boundedText.truncated);
      if (!isReadableResumeText(boundedText.text)) {
        setFieldErrors((current) => ({
          ...current,
          resume:
            "We could not find enough readable text in this PDF. It may be scanned or image-only; run OCR or upload an exported, text-based PDF.",
        }));
      }
    } catch (err) {
      setResumeText("");
      setResumeTextTruncated(false);
      const fallbackMessage =
        err instanceof Error && err.message
          ? err.message
          : "We could not read that PDF. Please try another file.";
      setFieldErrors((current) => ({ ...current, resume: fallbackMessage }));
    } finally {
      setIsReading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError("");
    const errors: Record<string, string> = {};
    if (!file) errors.resume = "Add your resume PDF to continue.";
    else if (!isReadableResumeText(resumeText))
      errors.resume =
        "Your resume needs at least 50 characters of readable text. The PDF may be scanned or image-only; run OCR or upload a text-based PDF.";
    if (!email.trim())
      errors.email = "Add the email where you would like your report sent.";
    else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()))
      errors.email = "That email address does not look quite right.";
    if (role === "Other / custom" && customRole.trim().length < 2)
      errors.role = "Tell us the role you are aiming for.";
    if (analysisMode === "job_match" && !jobDescription.trim())
      errors.jobDescription =
        "Add the job description to build a specific job match.";
    if (jobDescription.trim().length > MAX_JOB_DESCRIPTION_CHARS)
      errors.jobDescription =
        "The job description must be 20,000 characters or fewer.";
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || analyzeResume.isPending) return;

    analyzeResume.mutate(
      {
        data: {
          resumeText,
          analysisMode,
          fileName: file?.name,
          email: email.trim(),
          role: role || undefined,
          customRole: role === "Other / custom" ? customRole.trim() : undefined,
          jobDescription:
            analysisMode === "job_match" ? jobDescription.trim() : undefined,
          resumeTextTruncated,
        },
      },
      {
        onSuccess: (analysis) => {
          if (analysis.analysisMode !== analysisMode) {
            setSubmitError(
              "The analysis response did not match the selected mode. Please try again.",
            );
            return;
          }
          sessionStorage.setItem(
            ANALYSIS_STORAGE_KEY,
            JSON.stringify(analysis),
          );
          sessionStorage.setItem(
            INPUT_STORAGE_KEY,
            JSON.stringify({
              email: email.trim(),
              analysisMode,
              role,
              customRole: customRole.trim(),
              jobDescription: jobDescription.trim(),
              fileName: file?.name,
            } satisfies SavedInput),
          );
          setLocation("/results");
        },
        onError: (error) => {
          setSubmitError(getApiErrorMessage(error));
        },
      },
    );
  };

  return (
    <main className="app-shell grain">
      <TopBar />
      <div className="home-layout">
        <PageIntro />
        <section
          className="analysis-panel fade-up fade-up-delay-1"
          aria-labelledby="analysis-form-title"
        >
          <div className="panel-topline">
            <span className="panel-kicker">START HERE</span>
            <span className="panel-step">
              01 <span>/</span> {analysisMode === "job_match" ? "05" : "04"}
            </span>
          </div>
          <h2 id="analysis-form-title">
            Let&apos;s look at
            <br />
            <em>where you are.</em>
          </h2>
          <p className="panel-intro">
            A few details help us make the feedback relevant to the job you
            actually want.
          </p>
          <form onSubmit={handleSubmit} noValidate>
            <FileDropzone
              file={file}
              isReading={isReading}
              error={fieldErrors.resume ?? ""}
              onFile={handleFile}
              onClear={() => {
                setFile(null);
                setResumeText("");
                setResumeTextTruncated(false);
                setSubmitError("");
                setFieldErrors((current) => ({ ...current, resume: "" }));
              }}
            />
            {(resumeTextTruncated ||
              resumeText.length > MAX_ANALYSIS_RESUME_CHARS) && (
              <p
                className="input-warning"
                role="status"
                data-testid="warning-resume-truncated"
              >
                Only the first {MAX_ANALYSIS_RESUME_CHARS.toLocaleString()}{" "}
                extracted characters will be analyzed. The report will note that
                the resume text was truncated.
              </p>
            )}
            <div className="field-block">
              <div className="field-heading">
                <label className="field-label" htmlFor="analysis-mode-select">
                  02 <span>What would you like to review?</span>
                </label>
                <span className="field-hint">Choose one</span>
              </div>
              <div className="select-wrap">
                <select
                  id="analysis-mode-select"
                  value={analysisMode}
                  onChange={(event) => {
                    setAnalysisMode(
                      event.target.value === "job_match"
                        ? "job_match"
                        : "role_readiness",
                    );
                    setFieldErrors((current) => ({
                      ...current,
                      jobDescription: "",
                    }));
                  }}
                  data-testid="select-analysis-mode"
                >
                  <option value="role_readiness">General CV readiness</option>
                  <option value="job_match">Match to a specific job</option>
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </div>
              <p className="field-description">
                {analysisMode === "job_match"
                  ? "Compare your resume with a specific job posting."
                  : "Review overall CV quality and, if selected, suitability for a target role."}
              </p>
            </div>
            <div className="field-block">
              <div className="field-heading">
                <label className="field-label" htmlFor="role-select">
                  03 <span>Role you&apos;re targeting</span>
                </label>
                <span className="field-hint">Optional</span>
              </div>
              <div className="select-wrap">
                <select
                  id="role-select"
                  value={role}
                  onChange={(event) => {
                    setRole(event.target.value);
                    setFieldErrors((current) => ({ ...current, role: "" }));
                  }}
                  data-testid="select-role"
                >
                  {roles.map((option) => (
                    <option
                      key={option}
                      value={
                        option === "General CV quality (no target role)"
                          ? ""
                          : option
                      }
                    >
                      {option}
                    </option>
                  ))}
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </div>
              {role === "Other / custom" && (
                <input
                  className="text-input custom-role-input"
                  placeholder="e.g. Junior iOS Developer"
                  value={customRole}
                  onChange={(event) => setCustomRole(event.target.value)}
                  data-testid="input-custom-role"
                />
              )}
              {fieldErrors.role && (
                <p className="field-error" data-testid="error-role">
                  <CircleAlert size={15} /> {fieldErrors.role}
                </p>
              )}
            </div>
            {analysisMode === "job_match" && (
              <div className="field-block">
                <div className="field-heading">
                  <label className="field-label" htmlFor="job-description">
                    04 <span>Job description</span>
                  </label>
                  <span className="field-hint">Required for job match</span>
                </div>
                <p className="field-description">
                  Paste the job posting to compare its requirements and keywords
                  against evidence in your resume.
                </p>
                <textarea
                  id="job-description"
                  className="text-area-input"
                  value={jobDescription}
                  maxLength={MAX_JOB_DESCRIPTION_CHARS}
                  required
                  onChange={(event) => {
                    setJobDescription(event.target.value);
                    setFieldErrors((current) => ({
                      ...current,
                      jobDescription: "",
                    }));
                  }}
                  placeholder="Paste the job description here"
                  data-testid="input-job-description"
                />
                <p className="character-count">
                  {jobDescription.length.toLocaleString()} /{" "}
                  {MAX_JOB_DESCRIPTION_CHARS.toLocaleString()}
                </p>
                {fieldErrors.jobDescription && (
                  <p
                    className="field-error"
                    data-testid="error-job-description"
                  >
                    <CircleAlert size={15} /> {fieldErrors.jobDescription}
                  </p>
                )}
              </div>
            )}
            <div className="field-block">
              <div className="field-heading">
                <label className="field-label" htmlFor="email-input">
                  {analysisMode === "job_match" ? "05" : "04"}{" "}
                  <span>Where should we send your plan?</span>
                </label>
                <span className="field-hint">Required</span>
              </div>
              <div className="input-with-icon">
                <Mail size={17} aria-hidden="true" />
                <input
                  id="email-input"
                  className="text-input"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setFieldErrors((current) => ({ ...current, email: "" }));
                  }}
                  data-testid="input-email"
                />
              </div>
              {fieldErrors.email && (
                <p className="field-error" data-testid="error-email">
                  <CircleAlert size={15} /> {fieldErrors.email}
                </p>
              )}
              <p className="privacy-note">
                <span className="lock-mark" aria-hidden="true">
                  ·
                </span>{" "}
                Your email is only used to deliver this report.
              </p>
            </div>
            {submitError && (
              <div
                className="submit-error"
                role="alert"
                data-testid="error-submit"
              >
                <CircleAlert size={18} />
                <span>
                  <strong>We hit a snag.</strong>
                  {submitError}
                </span>
              </div>
            )}
            <button
              className="primary-button submit-button"
              type="submit"
              disabled={analyzeResume.isPending || isReading}
              data-testid="button-analyze"
            >
              {analyzeResume.isPending ? (
                <>
                  <span className="button-loader" /> Building your plan…
                </>
              ) : (
                <>
                  Analyze my resume <ArrowRight size={18} />
                </>
              )}
            </button>
            <p className="form-footnote">
              Usually takes under a minute. You can leave this tab open.
            </p>
          </form>
        </section>
      </div>
      <footer className="site-footer">
        <span>clearpath / career clarity, without the noise</span>
        <span className="mono-font">v1.0</span>
      </footer>
    </main>
  );
}

function ResultList({
  items,
  tone = "default",
  emptyText,
}: {
  items: string[];
  tone?: "default" | "warm" | "cool";
  emptyText?: string;
}) {
  if (!items.length)
    return (
      <p className="empty-list">
        {emptyText ?? "Nothing missing here — keep building on this."}
      </p>
    );
  return (
    <ul className={`result-list result-list-${tone}`}>
      {items.map((item, index) => (
        <li
          key={`${item}-${index}`}
          data-testid={`result-item-${tone}-${index}`}
        >
          <span className="list-marker">
            {tone === "warm" ? <Lightbulb size={14} /> : <Check size={14} />}
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function EvidenceList({
  items,
  emptyText,
}: {
  items: ResumeAnalysis["evidence"];
  emptyText: string;
}) {
  if (!items.length) return <p className="empty-list">{emptyText}</p>;
  return (
    <ul className="evidence-list">
      {items.map((item, index) => (
        <li key={`${item.source}-${item.excerpt}-${index}`}>
          <details>
            <summary>
              <span
                className={`evidence-strength evidence-strength-${item.strength}`}
              >
                {item.strength} evidence
              </span>{" "}
              · {item.source === "resume" ? "Resume" : "Job description"}
            </summary>
            <blockquote>“{item.excerpt}”</blockquote>
            <p>{item.assessment}</p>
          </details>
        </li>
      ))}
    </ul>
  );
}

function ResultsHeader({
  analysis,
  fileName,
}: {
  analysis: ResumeAnalysis;
  fileName?: string;
}) {
  const score = Math.max(0, Math.min(100, analysis.overallScore));
  return (
    <section className="results-hero fade-up">
      <div>
        <p className="eyebrow">
          <span className="eyebrow-line" /> YOUR CLEARPATH REVIEW
        </p>
        <h1 className="display-font results-title">
          There&apos;s a path
          <br />
          <em>forward.</em>
        </h1>
        <p className="results-context">
          <span className="analysis-mode-label">
            {analysis.analysisMode === "job_match"
              ? "Specific job match"
              : "General role readiness"}
          </span>
          {" · "}For{" "}
          <strong data-testid="text-result-role">{analysis.targetRole}</strong>
          {fileName ? (
            <>
              {" "}
              · <span data-testid="text-result-file">{fileName}</span>
            </>
          ) : null}
        </p>
      </div>
      <div className="score-wrap" data-testid="display-score">
        <div
          className="score-ring"
          style={{ "--score": `${score}%` } as CSSProperties}
        >
          <div className="score-inner">
            <strong>{score}</strong>
            <span>/ 100</span>
          </div>
        </div>
        <p>current signal</p>
      </div>
    </section>
  );
}

function Results() {
  const [, setLocation] = useLocation();
  const [analysis, setAnalysis] = useState<ResumeAnalysis | null>(null);
  const [savedInput, setSavedInput] = useState<SavedInput | null>(null);

  useEffect(() => {
    let collapsedDetails: HTMLDetailsElement[] = [];
    const expandDetailsForPrint = () => {
      collapsedDetails = Array.from(
        document.querySelectorAll<HTMLDetailsElement>(
          ".results-layout details:not([open])",
        ),
      );
      collapsedDetails.forEach((detail) => {
        detail.open = true;
      });
    };
    const restoreDetailsAfterPrint = () => {
      collapsedDetails.forEach((detail) => {
        detail.open = false;
      });
      collapsedDetails = [];
    };

    window.addEventListener("beforeprint", expandDetailsForPrint);
    window.addEventListener("afterprint", restoreDetailsAfterPrint);
    return () => {
      window.removeEventListener("beforeprint", expandDetailsForPrint);
      window.removeEventListener("afterprint", restoreDetailsAfterPrint);
      restoreDetailsAfterPrint();
    };
  }, []);

  useEffect(() => {
    try {
      const savedAnalysis = sessionStorage.getItem(ANALYSIS_STORAGE_KEY);
      const savedDetails = sessionStorage.getItem(INPUT_STORAGE_KEY);
      if (savedAnalysis) {
        const parsedAnalysis: unknown = JSON.parse(savedAnalysis);
        setAnalysis(isCurrentAnalysis(parsedAnalysis) ? parsedAnalysis : null);
      }
      if (savedDetails) setSavedInput(JSON.parse(savedDetails) as SavedInput);
    } catch {
      setAnalysis(null);
    }
  }, []);

  const scoreLabel = useMemo(() => {
    if (!analysis) return "";
    if (analysis.overallScore >= 80) return "Strong foundation";
    if (analysis.overallScore >= 60) return "Promising foundation";
    return "Worth strengthening";
  }, [analysis]);

  if (!analysis) {
    return (
      <main className="app-shell grain">
        <TopBar compact />
        <section className="results-empty fade-up">
          <div className="empty-orbit">
            <FileText size={28} />
          </div>
          <p className="eyebrow">
            <span className="eyebrow-line" /> NOTHING HERE YET
          </p>
          <h1 className="display-font">
            Your review is
            <br />
            <em>waiting for you.</em>
          </h1>
          <p>Upload a resume and we&apos;ll turn it into a clear next step.</p>
          <Link
            href="/"
            className="primary-button"
            data-testid="link-start-analysis"
          >
            Start an analysis <ArrowRight size={18} />
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell grain">
      <TopBar compact />
      <div className="results-layout">
        <ResultsHeader analysis={analysis} fileName={savedInput?.fileName} />
        <div className="result-status fade-up fade-up-delay-1">
          <div className="status-check">
            <CheckCircle2 size={19} />
          </div>
          <div>
            <strong>{scoreLabel}</strong>
            <span>{analysis.overallAssessment}</span>
          </div>
          <span className="status-role mono-font">
            {analysis.analysisMode === "job_match"
              ? "JOB MATCH"
              : "ROLE READINESS"}
          </span>
        </div>
        <section
          className="analysis-section score-breakdown-section fade-up"
          aria-labelledby="score-breakdown-heading"
          data-testid="score-breakdown"
        >
          <div className="analysis-section-heading">
            <div>
              <p className="eyebrow">
                <span className="eyebrow-line" /> TRANSPARENT SCORING
              </p>
              <h2 className="display-font" id="score-breakdown-heading">
                How the score
                <br />
                <em>was calculated.</em>
              </h2>
            </div>
            <p>
              Each dimension is scored from resume evidence. Weighted
              contributions add up to the overall score.
            </p>
          </div>
          <div className="score-breakdown-list">
            {analysis.scoreBreakdown.map((item) => (
              <details className="score-dimension" key={item.dimension}>
                <summary>
                  <span className="dimension-title">
                    {dimensionLabels[item.dimension]}
                  </span>
                  <span className="dimension-value">{item.score}/100</span>
                  <span className="dimension-weight">
                    {item.weight}% weight · {item.weightedContribution} points
                  </span>
                  <progress
                    max={100}
                    value={item.score}
                    aria-label={`${dimensionLabels[item.dimension]} score`}
                  />
                </summary>
                <div className="dimension-details">
                  <p>{item.explanation}</p>
                  <h3>Supporting evidence</h3>
                  <EvidenceList
                    items={item.evidence}
                    emptyText="No supporting excerpt was identified."
                  />
                  <h3>Gaps or missing evidence</h3>
                  <ResultList
                    items={item.gaps}
                    emptyText="No specific gap was identified for this dimension."
                  />
                  {item.recommendations.length > 0 && (
                    <>
                      <h3>Suggested improvements</h3>
                      <ResultList items={item.recommendations} />
                    </>
                  )}
                </div>
              </details>
            ))}
          </div>
        </section>
        <section className="results-grid fade-up fade-up-delay-2">
          <article className="result-card strengths-card">
            <div className="card-label">
              <span className="card-index">01</span> What&apos;s working
            </div>
            <h2 className="display-font">
              Keep these
              <br />
              <em>signals strong.</em>
            </h2>
            <ResultList
              items={analysis.strengths}
              tone="cool"
              emptyText="Your review is still taking shape."
            />
          </article>
          <article className="result-card missing-card">
            <div className="card-label">
              <span className="card-index">02</span> Room to grow
            </div>
            <h2 className="display-font">
              Close the
              <br />
              <em>right gaps.</em>
            </h2>
            <ResultList
              items={analysis.missingEvidence}
              tone="warm"
              emptyText="No major missing evidence was flagged."
            />
          </article>
          <article className="result-card ats-card">
            <div className="card-label">
              <span className="card-index">03</span> ATS read
            </div>
            <h2 className="display-font">
              Make it easier
              <br />
              <em>to find you.</em>
            </h2>
            <p className="ats-summary">{analysis.atsAssessment.summary}</p>
            <ResultList
              items={analysis.atsAssessment.formattingIndicators}
              tone="default"
              emptyText="No text-based ATS issues were identified."
            />
          </article>
          <article className="result-card recommendation-card">
            <div className="card-label">
              <span className="card-index">04</span> Your recommendation
            </div>
            <div className="recommendation-mark">
              <Target size={20} />
            </div>
            <p
              className="recommendation-copy"
              data-testid="text-recommendation"
            >
              {analysis.overallAssessment}
            </p>
          </article>
        </section>
        <section
          className="analysis-section evidence-section fade-up"
          aria-labelledby="evidence-heading"
        >
          <div className="analysis-section-heading">
            <div>
              <p className="eyebrow">
                <span className="eyebrow-line" /> SUPPORTING DETAILS
              </p>
              <h2 className="display-font" id="evidence-heading">
                Evidence behind
                <br />
                <em>the assessment.</em>
              </h2>
            </div>
            <p>
              Quoted text is checked against the supplied resume or job
              description.
            </p>
          </div>
          <EvidenceList
            items={analysis.evidence}
            emptyText="No direct evidence excerpts were returned."
          />
          {analysis.criticalIssues.length > 0 && (
            <div className="critical-issues" data-testid="critical-issues">
              <h3>Critical issues</h3>
              <ResultList items={analysis.criticalIssues} tone="warm" />
            </div>
          )}
        </section>
        <section
          className="analysis-section recommendations-section fade-up"
          aria-labelledby="recommendations-heading"
        >
          <div className="suggestions-heading">
            <div>
              <p className="eyebrow">
                <span className="eyebrow-line" /> YOUR NEXT MOVES
              </p>
              <h2 className="display-font" id="recommendations-heading">
                Prioritized steps.
                <br />
                <em>Real momentum.</em>
              </h2>
            </div>
            <p>
              Recommendations are based on the information supplied. Add missing
              facts only when they are accurate.
            </p>
          </div>
          <div className="recommendation-list">
            {analysis.recommendations.length ? (
              analysis.recommendations.map((item, index) => (
                <article
                  className={`recommendation-item recommendation-${item.priority}`}
                  key={`${item.issue}-${index}`}
                  data-testid={`suggestion-${index}`}
                >
                  <div className="recommendation-priority">{item.priority}</div>
                  <div className="recommendation-content">
                    <h3>{item.issue}</h3>
                    <p>{item.whyItMatters}</p>
                    <p>
                      <strong>{item.section}:</strong> {item.improvement}
                    </p>
                    {item.example && (
                      <p>
                        <strong>Example:</strong> {item.example}
                      </p>
                    )}
                    {item.informationNeeded && (
                      <p>
                        <strong>Information needed:</strong>{" "}
                        {item.informationNeeded}
                      </p>
                    )}
                  </div>
                </article>
              ))
            ) : (
              <div className="empty-list">
                No additional suggestions were returned for this review.
              </div>
            )}
          </div>
        </section>
        <section
          className="analysis-section ats-details-section"
          aria-labelledby="ats-details-heading"
        >
          <div className="analysis-section-heading">
            <div>
              <p className="eyebrow">
                <span className="eyebrow-line" /> TEXT-BASED ATS ESTIMATE
              </p>
              <h2 className="display-font" id="ats-details-heading">
                Readable signals,
                <br />
                <em>not guarantees.</em>
              </h2>
            </div>
            <p>{analysis.atsAssessment.summary}</p>
          </div>
          <div className="ats-detail-grid">
            <div>
              <h3>Section headings</h3>
              <ResultList
                items={analysis.atsAssessment.sectionHeadings}
                emptyText="No clear headings were identified."
              />
            </div>
            <div>
              <h3>Strongest sections</h3>
              <ResultList
                items={analysis.atsAssessment.strongestSections}
                emptyText="No strongest section was identified."
                tone="cool"
              />
            </div>
            <div>
              <h3>Contact information</h3>
              <p>{analysis.atsAssessment.contactInformation}</p>
            </div>
            <div>
              <h3>Employment and education</h3>
              <p>{analysis.atsAssessment.employmentEducation}</p>
            </div>
            <div>
              <h3>Date consistency</h3>
              <p>{analysis.atsAssessment.dateConsistency}</p>
            </div>
          </div>
          <div className="keyword-analysis">
            <h3>
              {analysis.analysisMode === "job_match"
                ? "Job-description keyword match"
                : "Role-related keyword suggestions"}
              {" · "}
              {analysis.keywordAnalysis.source.replaceAll("_", " ")}
            </h3>
            <p>{analysis.keywordAnalysis.summary}</p>
            {analysis.keywordAnalysis.matches.length ? (
              <ul className="keyword-list">
                {analysis.keywordAnalysis.matches.map((item, index) => (
                  <li
                    key={`${item.term}-${index}`}
                    className={`keyword-${item.status}`}
                  >
                    <span>
                      <strong>{item.term}</strong>
                      <small>{item.expectation.replaceAll("_", " ")}</small>
                    </span>
                    <span>{item.status.replaceAll("_", " ")}</span>
                    <EvidenceList
                      items={item.evidence}
                      emptyText="No resume excerpt supports this keyword."
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-list">
                No specific keywords were identified for comparison.
              </p>
            )}
          </div>
        </section>
        <section
          className="analysis-section confidence-section"
          aria-labelledby="confidence-heading"
        >
          <div>
            <p className="eyebrow">
              <span className="eyebrow-line" /> CONFIDENCE & LIMITATIONS
            </p>
            <h2 className="display-font" id="confidence-heading">
              How certain is
              <br />
              <em>this review?</em>
            </h2>
            <p className="confidence-score">
              {analysis.confidence.score}/100 confidence
            </p>
            <p>{analysis.confidence.explanation}</p>
          </div>
          <div>
            <h3>Limitations</h3>
            <ResultList
              items={analysis.limitations}
              emptyText="No additional limitations were reported."
            />
            {analysis.inputTruncated && (
              <p className="input-warning" role="status">
                The resume text was truncated before analysis. This is not a
                review of the complete resume.
              </p>
            )}
          </div>
        </section>
        <section
          className={`email-confirmation fade-up ${analysis.emailSent ? "email-confirmed" : "email-not-sent"}`}
          data-testid="status-email-delivery"
        >
          <div className="email-icon">
            <Mail size={19} />
          </div>
          <div>
            <strong>
              {analysis.emailSent
                ? "Your analysis summary is on its way."
                : "Your report is ready here."}
            </strong>
            <span>
              {analysis.emailSent
                ? `A summary was sent to ${savedInput?.email ?? "your email address"}. Your full report remains available on this page.`
                : "We could not confirm email delivery, but your results are safely shown above."}
            </span>
          </div>
          {analysis.emailSent && <Check size={18} />}
        </section>
        <div className="results-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              sessionStorage.removeItem(ANALYSIS_STORAGE_KEY);
              sessionStorage.removeItem(INPUT_STORAGE_KEY);
              setLocation("/");
            }}
            data-testid="button-analyze-another"
          >
            <RotateCcw size={16} /> Analyze another resume
          </button>
          <button
            className="text-button"
            type="button"
            onClick={() => window.print()}
            data-testid="button-print-results"
          >
            Print / Save as PDF <ArrowRight size={16} />
          </button>
        </div>
      </div>
      <footer className="site-footer">
        <span>clearpath / career clarity, without the noise</span>
        <span className="mono-font">RESULTS</span>
      </footer>
    </main>
  );
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/results" component={Results} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
