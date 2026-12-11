import { type ChangeEvent, type CSSProperties, type DragEvent, type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAnalyzeResume, type ResumeAnalysis } from '@workspace/api-client-react';
import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, CircleAlert, FileText, Lightbulb, Mail, RotateCcw, Sparkles, Target, Upload, X } from 'lucide-react';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Link, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';

const queryClient = new QueryClient();
const ANALYSIS_STORAGE_KEY = 'resume-analyzer-latest-analysis';
const INPUT_STORAGE_KEY = 'resume-analyzer-latest-input';

type SavedInput = {
  email: string;
  role: string;
  customRole: string;
  fileName?: string;
};

const roles = [
  'Let AI infer the best role',
  'Backend Developer',
  'Frontend Developer',
  'HR / Human Resources',
  'Other / custom',
];

GlobalWorkerOptions.workerSrc = workerUrl;

function BrandMark() {
  return (
    <Link href="/" className="brand-mark" data-testid="link-home">
      <span className="brand-mark-icon" aria-hidden="true"><Sparkles size={17} strokeWidth={2.5} /></span>
      <span className="brand-name">clearpath</span>
    </Link>
  );
}

function TopBar({ compact = false }: { compact?: boolean }) {
  return (
    <header className={`top-bar ${compact ? 'top-bar-compact' : ''}`}>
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
      <p className="eyebrow"><span className="eyebrow-line" /> YOUR NEXT STEP, MADE CLEAR</p>
      <h1 className="display-font intro-title">A better read<br /><em>on your resume.</em></h1>
      <p className="intro-copy">
        Upload your resume and get an honest, useful plan for the role you want next.
        No mystery score. Just clear signals and practical momentum.
      </p>
      <div className="trust-row" aria-label="What to expect">
        <span><Check size={14} /> Honest feedback</span>
        <span><Check size={14} /> Role-aware review</span>
        <span><Check size={14} /> Sent to your inbox</span>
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
    event.target.value = '';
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
        <label className="field-label" htmlFor="resume-file">01 <span>Resume PDF</span></label>
        <span className="field-hint">Required</span>
      </div>
      {!file ? (
        <label
          htmlFor="resume-file"
          className={`dropzone ${isDragging ? 'dropzone-dragging' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          data-testid="dropzone-resume"
        >
          <input id="resume-file" type="file" accept=".pdf,application/pdf" onChange={handleInput} data-testid="input-resume-file" />
          <span className="dropzone-icon"><Upload size={20} /></span>
          <span className="dropzone-title">{isDragging ? 'Drop it here' : 'Choose a PDF or drag it here'}</span>
          <span className="dropzone-subtitle">We read the text in your browser before sending it for review.</span>
          <span className="dropzone-format">PDF only · up to 10 MB</span>
        </label>
      ) : (
        <div className="file-selected" data-testid="status-file-selected">
          <span className="file-selected-icon"><FileText size={20} /></span>
          <span className="file-meta">
            <strong data-testid="text-file-name">{file.name}</strong>
            <small>{isReading ? 'Reading resume text…' : `${(file.size / 1024).toFixed(0)} KB · Ready to review`}</small>
          </span>
          <button type="button" className="icon-button" onClick={onClear} aria-label="Remove resume" data-testid="button-remove-resume"><X size={18} /></button>
        </div>
      )}
      {error && <p className="field-error" data-testid="error-resume"><CircleAlert size={15} /> {error}</p>}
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
      pageTexts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }
    return pageTexts.join(' ').replace(/\u0000/g, ' ').replace(/\s+/g, ' ').trim();
  } finally {
    await pdf.cleanup().catch(() => undefined);
  }
}

async function extractTextOnServer(nextFile: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', nextFile);
  const response = await fetch('/api/resume/extract', {
    method: 'POST',
    body: formData,
  });
  const payload = (await response.json().catch(() => null)) as { text?: string; error?: string } | null;
  if (!response.ok) {
    throw new Error(payload?.error || `PDF extraction failed with status ${response.status}.`);
  }
  return (payload?.text ?? '').replace(/\u0000/g, ' ').replace(/\s+/g, ' ').trim();
}

function getApiErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const data = (error as { data?: unknown }).data;
    if (typeof data === 'object' && data !== null && 'error' in data && typeof (data as { error?: unknown }).error === 'string') {
      return (data as { error: string }).error;
    }
  }
  return error instanceof Error ? error.message : 'Something interrupted the review. Please try again.';
}

function Home() {
  const [, setLocation] = useLocation();
  const analyzeResume = useAnalyzeResume();
  const [file, setFile] = useState<File | null>(null);
  const [resumeText, setResumeText] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('');
  const [customRole, setCustomRole] = useState('');
  const [isReading, setIsReading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState('');

  const handleFile = async (nextFile: File) => {
    setSubmitError('');
    setFieldErrors((current) => ({ ...current, resume: '' }));
    if (nextFile.type !== 'application/pdf' && !nextFile.name.toLowerCase().endsWith('.pdf')) {
      setFile(null);
      setResumeText('');
      setFieldErrors((current) => ({ ...current, resume: 'Please choose a PDF resume.' }));
      return;
    }
    if (nextFile.size > 10 * 1024 * 1024) {
      setFieldErrors((current) => ({ ...current, resume: 'That file is over 10 MB. Try a smaller PDF.' }));
      return;
    }
    setFile(nextFile);
    setIsReading(true);
    try {
      let text = '';
      let browserError: unknown = null;

      try {
        text = await extractTextInBrowser(nextFile);
      } catch (err) {
        browserError = err;
        console.warn('Browser PDF extraction failed, falling back to server extraction:', err);
      }

      if (text.length < 50) {
        try {
          const serverText = await extractTextOnServer(nextFile);
          if (serverText.length > text.length) {
            text = serverText;
          }
        } catch (serverErr) {
          if (browserError) {
            throw serverErr;
          }
        }
      }

      const boundedText = text.slice(0, 100000);
      setResumeText(boundedText);
      if (boundedText.length < 50) {
        setFieldErrors((current) => ({ ...current, resume: 'We could not find enough readable text in this PDF. Try an exported, text-based resume.' }));
      }
    } catch (err) {
      setResumeText('');
      const fallbackMessage = err instanceof Error && err.message ? err.message : 'We could not read that PDF. Please try another file.';
      setFieldErrors((current) => ({ ...current, resume: fallbackMessage }));
    } finally {
      setIsReading(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError('');
    const errors: Record<string, string> = {};
    if (!file) errors.resume = 'Add your resume PDF to continue.';
    else if (resumeText.length < 50) errors.resume = 'Your resume needs at least 50 characters of readable text.';
    if (!email.trim()) errors.email = 'Add the email where you would like your report sent.';
    else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) errors.email = 'That email address does not look quite right.';
    if (role === 'Other / custom' && customRole.trim().length < 2) errors.role = 'Tell us the role you are aiming for.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || analyzeResume.isPending) return;

    analyzeResume.mutate({
      data: {
        resumeText,
        fileName: file?.name,
        email: email.trim(),
        role: role || undefined,
        customRole: role === 'Other / custom' ? customRole.trim() : undefined,
      },
    }, {
      onSuccess: (analysis) => {
        sessionStorage.setItem(ANALYSIS_STORAGE_KEY, JSON.stringify(analysis));
        sessionStorage.setItem(INPUT_STORAGE_KEY, JSON.stringify({
          email: email.trim(),
          role,
          customRole: customRole.trim(),
          fileName: file?.name,
        } satisfies SavedInput));
        setLocation('/results');
      },
      onError: (error) => {
        setSubmitError(getApiErrorMessage(error));
      },
    });
  };

  return (
    <main className="app-shell grain">
      <TopBar />
      <div className="home-layout">
        <PageIntro />
        <section className="analysis-panel fade-up fade-up-delay-1" aria-labelledby="analysis-form-title">
          <div className="panel-topline">
            <span className="panel-kicker">START HERE</span>
            <span className="panel-step">01 <span>/</span> 03</span>
          </div>
          <h2 id="analysis-form-title">Let&apos;s look at<br /><em>where you are.</em></h2>
          <p className="panel-intro">A few details help us make the feedback relevant to the job you actually want.</p>
          <form onSubmit={handleSubmit} noValidate>
            <FileDropzone
              file={file}
              isReading={isReading}
              error={fieldErrors.resume ?? ''}
              onFile={handleFile}
              onClear={() => { setFile(null); setResumeText(''); setSubmitError(''); setFieldErrors((current) => ({ ...current, resume: '' })); }}
            />
            <div className="field-block">
              <div className="field-heading">
                <label className="field-label" htmlFor="role-select">02 <span>Role you&apos;re targeting</span></label>
                <span className="field-hint">Required</span>
              </div>
              <div className="select-wrap">
                <select id="role-select" value={role} onChange={(event) => { setRole(event.target.value); setFieldErrors((current) => ({ ...current, role: '' })); }} data-testid="select-role">
                  {roles.map((option) => <option key={option} value={option === 'Let AI infer the best role' ? '' : option}>{option}</option>)}
                </select>
                <ChevronDown size={17} aria-hidden="true" />
              </div>
              {role === 'Other / custom' && (
                <input
                  className="text-input custom-role-input"
                  placeholder="e.g. Junior iOS Developer"
                  value={customRole}
                  onChange={(event) => setCustomRole(event.target.value)}
                  data-testid="input-custom-role"
                />
              )}
              {fieldErrors.role && <p className="field-error" data-testid="error-role"><CircleAlert size={15} /> {fieldErrors.role}</p>}
            </div>
            <div className="field-block">
              <div className="field-heading">
                <label className="field-label" htmlFor="email-input">03 <span>Where should we send your plan?</span></label>
                <span className="field-hint">Required</span>
              </div>
              <div className="input-with-icon">
                <Mail size={17} aria-hidden="true" />
                <input id="email-input" className="text-input" type="email" placeholder="you@example.com" value={email} onChange={(event) => { setEmail(event.target.value); setFieldErrors((current) => ({ ...current, email: '' })); }} data-testid="input-email" />
              </div>
              {fieldErrors.email && <p className="field-error" data-testid="error-email"><CircleAlert size={15} /> {fieldErrors.email}</p>}
              <p className="privacy-note"><span className="lock-mark" aria-hidden="true">·</span> Your email is only used to deliver this report.</p>
            </div>
            {submitError && (
              <div className="submit-error" role="alert" data-testid="error-submit">
                <CircleAlert size={18} />
                <span><strong>We hit a snag.</strong>{submitError}</span>
              </div>
            )}
            <button className="primary-button submit-button" type="submit" disabled={analyzeResume.isPending || isReading} data-testid="button-analyze">
              {analyzeResume.isPending ? <><span className="button-loader" /> Building your plan…</> : <>Analyze my resume <ArrowRight size={18} /></>}
            </button>
            <p className="form-footnote">Usually takes under a minute. You can leave this tab open.</p>
          </form>
        </section>
      </div>
      <footer className="site-footer"><span>clearpath / career clarity, without the noise</span><span className="mono-font">v1.0</span></footer>
    </main>
  );
}

function ResultList({ items, tone = 'default', emptyText }: { items: string[]; tone?: 'default' | 'warm' | 'cool'; emptyText?: string }) {
  if (!items.length) return <p className="empty-list">{emptyText ?? 'Nothing missing here — keep building on this.'}</p>;
  return (
    <ul className={`result-list result-list-${tone}`}>
      {items.map((item, index) => (
        <li key={`${item}-${index}`} data-testid={`result-item-${tone}-${index}`}>
          <span className="list-marker">{tone === 'warm' ? <Lightbulb size={14} /> : <Check size={14} />}</span>
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

function ResultsHeader({ analysis, fileName }: { analysis: ResumeAnalysis; fileName?: string }) {
  const score = Math.max(0, Math.min(100, analysis.score));
  return (
    <section className="results-hero fade-up">
      <div>
        <p className="eyebrow"><span className="eyebrow-line" /> YOUR CLEARPATH REVIEW</p>
        <h1 className="display-font results-title">There&apos;s a path<br /><em>forward.</em></h1>
        <p className="results-context">For <strong data-testid="text-result-role">{analysis.role}</strong>{fileName ? <> · <span data-testid="text-result-file">{fileName}</span></> : null}</p>
      </div>
      <div className="score-wrap" data-testid="display-score">
        <div className="score-ring" style={{ '--score': `${score}%` } as CSSProperties}>
          <div className="score-inner"><strong>{score}</strong><span>/ 100</span></div>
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
    try {
      const savedAnalysis = sessionStorage.getItem(ANALYSIS_STORAGE_KEY);
      const savedDetails = sessionStorage.getItem(INPUT_STORAGE_KEY);
      if (savedAnalysis) setAnalysis(JSON.parse(savedAnalysis) as ResumeAnalysis);
      if (savedDetails) setSavedInput(JSON.parse(savedDetails) as SavedInput);
    } catch {
      setAnalysis(null);
    }
  }, []);

  const scoreLabel = useMemo(() => {
    if (!analysis) return '';
    if (analysis.score >= 80) return 'Strong foundation';
    if (analysis.score >= 60) return 'Promising foundation';
    return 'Worth strengthening';
  }, [analysis]);

  if (!analysis) {
    return (
      <main className="app-shell grain">
        <TopBar compact />
        <section className="results-empty fade-up">
          <div className="empty-orbit"><FileText size={28} /></div>
          <p className="eyebrow"><span className="eyebrow-line" /> NOTHING HERE YET</p>
          <h1 className="display-font">Your review is<br /><em>waiting for you.</em></h1>
          <p>Upload a resume and we&apos;ll turn it into a clear next step.</p>
          <Link href="/" className="primary-button" data-testid="link-start-analysis">Start an analysis <ArrowRight size={18} /></Link>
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
          <div className="status-check"><CheckCircle2 size={19} /></div>
          <div><strong>{scoreLabel}</strong><span>This is a starting point, not a verdict. Your experience is bigger than one number.</span></div>
          <span className="status-role mono-font">{analysis.role}</span>
        </div>
        <section className="results-grid fade-up fade-up-delay-2">
          <article className="result-card strengths-card">
            <div className="card-label"><span className="card-index">01</span> What&apos;s working</div>
            <h2 className="display-font">Keep these<br /><em>signals strong.</em></h2>
            <ResultList items={analysis.strengths} tone="cool" emptyText="Your review is still taking shape." />
          </article>
          <article className="result-card missing-card">
            <div className="card-label"><span className="card-index">02</span> Room to grow</div>
            <h2 className="display-font">Close the<br /><em>right gaps.</em></h2>
            <ResultList items={analysis.missingSkills} tone="warm" emptyText="No major gaps were flagged." />
          </article>
          <article className="result-card ats-card">
            <div className="card-label"><span className="card-index">03</span> ATS read</div>
            <h2 className="display-font">Make it easier<br /><em>to find you.</em></h2>
            <ResultList items={analysis.atsFeedback} tone="default" emptyText="Your resume is giving a clear ATS signal." />
          </article>
          <article className="result-card recommendation-card">
            <div className="card-label"><span className="card-index">04</span> Your recommendation</div>
            <div className="recommendation-mark"><Target size={20} /></div>
            <p className="recommendation-copy" data-testid="text-recommendation">{analysis.recommendation}</p>
          </article>
        </section>
        <section className="suggestions-section fade-up fade-up-delay-3">
          <div className="suggestions-heading">
            <div><p className="eyebrow"><span className="eyebrow-line" /> YOUR NEXT MOVES</p><h2 className="display-font">Small edits.<br /><em>Real momentum.</em></h2></div>
            <p>Start with the suggestion that feels most doable. Progress does not need to be dramatic to count.</p>
          </div>
          <div className="suggestion-list">
            {analysis.suggestions.length ? analysis.suggestions.map((suggestion, index) => (
              <div className="suggestion-row" key={`${suggestion}-${index}`} data-testid={`suggestion-${index}`}>
                <span className="suggestion-number mono-font">0{index + 1}</span><span>{suggestion}</span><ArrowRight size={17} />
              </div>
            )) : <div className="empty-list">No additional suggestions were returned for this review.</div>}
          </div>
        </section>
        <section className={`email-confirmation fade-up ${analysis.emailSent ? 'email-confirmed' : 'email-not-sent'}`} data-testid="status-email-delivery">
          <div className="email-icon"><Mail size={19} /></div>
          <div><strong>{analysis.emailSent ? 'Your full report is on its way.' : 'Your report is ready here.'}</strong><span>{analysis.emailSent ? `Sent to ${savedInput?.email ?? 'your email address'}.` : 'We could not confirm email delivery, but your results are safely shown above.'}</span></div>
          {analysis.emailSent && <Check size={18} />}
        </section>
        <div className="results-actions">
          <button className="secondary-button" type="button" onClick={() => { sessionStorage.removeItem(ANALYSIS_STORAGE_KEY); sessionStorage.removeItem(INPUT_STORAGE_KEY); setLocation('/'); }} data-testid="button-analyze-another"><RotateCcw size={16} /> Analyze another resume</button>
          <button className="text-button" type="button" onClick={() => window.print()} data-testid="button-print-results">Save this page <ArrowRight size={16} /></button>
        </div>
      </div>
      <footer className="site-footer"><span>clearpath / career clarity, without the noise</span><span className="mono-font">RESULTS</span></footer>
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
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;