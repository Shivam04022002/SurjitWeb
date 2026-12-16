import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowRight, ArrowLeft, ShieldCheck, CalendarClock, Wallet, Clock, CircleCheck, CircleAlert, LoaderCircle } from 'lucide-react';
import logo from '../../assets/logo-4-2048x319.png';
import FileField from './FileField';
import { submitLandingLead } from '../../services/api';
import {
    TENURE_OPTIONS, EMI_FREQUENCIES, DOCUMENT_KINDS, IMAGE_KINDS, STEP1_FIELDS, STEP2_FIELDS,
    validateStep1, validateStep2, formatRupees, digitsOnly, toSubmission,
    fieldErrorsFrom, utmFrom, newSubmissionKey, keepFileErrors, hasErrorsIn,
} from './leadRules';
import './CampaignLoanApplication.css';

// Where the applicant is sent once the server has confirmed the application.
const REDIRECT_URL = import.meta.env.VITE_LEAD_REDIRECT_URL || 'https://surjitfinance.com/';
const REDIRECT_SECONDS = 6;

const EMPTY = {
    applicantName: '', mobile: '', city: '', pinCode: '',
    loanAmount: '', tenureMonths: '', emiFrequency: '',
    shopName: '', consent: false,
    website: '', // honeypot — hidden from people
};

const STEPS = [
    { n: 1, title: 'Personal & Loan Details' },
    { n: 2, title: 'Shop Details' },
];

const Field = ({ id, label, error, hint, className = '', children }) => (
    <div className={`lp-field ${className} ${error ? 'has-error' : ''}`}>
        <label className="lp-label" htmlFor={id}>{label} <span className="lp-req" aria-hidden="true">*</span></label>
        {children}
        {hint && !error && <p className="lp-hint" id={`${id}-hint`}>{hint}</p>}
        {error && <p className="lp-error" id={`${id}-error`} role="alert">{error}</p>}
    </div>
);

const describedBy = (id, error, hint) => [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

const CampaignLoanApplication = () => {
    const location = useLocation();
    const [step, setStep] = useState(1);
    const [values, setValues] = useState(EMPTY);
    const [files, setFiles] = useState({ aadhaarDoc: null, panDoc: null, shopImage: null, registrationDoc: null });
    const [errors, setErrors] = useState({});
    const [status, setStatus] = useState('idle'); // idle | submitting | success
    const [progress, setProgress] = useState(0);
    const [formError, setFormError] = useState('');
    const [leadId, setLeadId] = useState('');
    const [countdown, setCountdown] = useState(REDIRECT_SECONDS);
    const formTopRef = useRef(null);
    // One key per application, reused by every retry of it, so the server
    // never stores the same application twice.
    const submissionKey = useRef(newSubmissionKey());
    // Synchronous lock for one submission attempt. React state (`status`) only
    // changes on the next render, so a second click or Enter press in the same
    // moment would still see 'idle'; this ref is set before anything else runs.
    const submitLock = useRef(false);
    const utm = useMemo(() => utmFrom(location.search), [location.search]);
    const submitting = status === 'submitting';

    useEffect(() => {
        document.title = 'Apply for a Business Loan | Surjit Finance';
        // A campaign page: keep it out of search results.
        const meta = document.createElement('meta');
        meta.name = 'robots';
        meta.content = 'noindex, nofollow';
        document.head.appendChild(meta);
        return () => meta.remove();
    }, []);

    // After a confirmed submission: count down, then leave for the main site.
    useEffect(() => {
        if (status !== 'success') return undefined;
        if (countdown <= 0) { window.location.assign(REDIRECT_URL); return undefined; }
        const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
        return () => clearTimeout(t);
    }, [status, countdown]);

    const set = (field) => (e) => {
        const raw = e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e;
        let v = raw;
        if (field === 'mobile') v = digitsOnly(raw, 10);
        if (field === 'pinCode') v = digitsOnly(raw, 6);
        if (field === 'loanAmount') v = digitsOnly(raw, 9);
        setValues((s) => ({ ...s, [field]: v }));
        if (errors[field]) setErrors((s) => ({ ...s, [field]: undefined }));
    };

    const setFile = (field) => (file, message) => {
        setFiles((s) => ({ ...s, [field]: file }));
        setErrors((s) => ({ ...s, [field]: message || undefined }));
    };

    const focusFirstError = (errs, order) => {
        const first = order.find((f) => errs[f]);
        if (!first) return;
        requestAnimationFrame(() => {
            const el = document.getElementById(`lp-${first}`);
            if (!el) return;
            (el.closest('.lp-field, .lp-file, .lp-consent') || el).scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.focus({ preventScroll: true });
        });
    };

    const scrollToForm = () => formTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const onContinue = () => {
        const errs = keepFileErrors(validateStep1(values, files), errors, files);
        setErrors(errs);
        setFormError('');
        if (hasErrorsIn(errs, STEP1_FIELDS)) { focusFirstError(errs, STEP1_FIELDS); return; }
        setStep(2);
        scrollToForm();
    };

    const onBack = () => {
        if (submitting) return;
        setFormError('');
        setStep(1);
        scrollToForm();
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        if (submitLock.current || status === 'success') return; // no double submission
        if (step === 1) { onContinue(); return; }

        // Step 1 is re-checked too, in case anything changed since Continue.
        const errs1 = keepFileErrors(validateStep1(values, files), errors, files);
        if (hasErrorsIn(errs1, STEP1_FIELDS)) { setErrors(errs1); setStep(1); focusFirstError(errs1, STEP1_FIELDS); return; }
        const errs2 = keepFileErrors(validateStep2(values, files), errors, files);
        setErrors(errs2);
        if (hasErrorsIn(errs2, STEP2_FIELDS)) { focusFirstError(errs2, STEP2_FIELDS); return; }

        const fd = new FormData();
        Object.entries(toSubmission(values)).forEach(([k, v]) => fd.append(k, v));
        Object.entries(files).forEach(([k, f]) => fd.append(k, f, f.name));
        Object.entries(utm).forEach(([k, v]) => v && fd.append(k, v));
        fd.append('sourcePage', location.pathname);
        if (document.referrer) fd.append('referrer', document.referrer);
        fd.append('website', values.website);
        fd.append('submissionKey', submissionKey.current);

        submitLock.current = true;
        setStatus('submitting');
        setFormError('');
        setProgress(0);
        try {
            const res = await submitLandingLead(fd, setProgress);
            const id = res?.data?.leadId;
            if (!res?.success || !id) throw new Error('unconfirmed');
            setLeadId(id);
            setStatus('success');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
            // Everything entered is kept; the applicant can correct or retry.
            submitLock.current = false;
            setStatus('idle');
            setProgress(0);
            const res = err?.response;
            if (res?.status === 400 && Array.isArray(res.data?.errors) && res.data.errors.length) {
                const mapped = fieldErrorsFrom(res.data.errors);
                setErrors(mapped.errors);
                setStep(mapped.step);
                setFormError('Please correct the highlighted fields and submit again.');
                focusFirstError(mapped.errors, mapped.step === 1 ? STEP1_FIELDS : STEP2_FIELDS);
            } else if (res?.status === 429) {
                setFormError(res.data?.message || 'Too many attempts. Please wait a while and try again.');
            } else if (res) {
                setFormError(res.data?.message || 'Something went wrong while submitting. Please try again.');
            } else {
                setFormError('We could not reach our server. Please check your internet connection and try again.');
            }
        }
    };

    if (status === 'success') {
        return (
            <div className="lp-page">
                <header className="lp-header"><img src={logo} alt="Surjit Finance" className="lp-logo" /></header>
                <main className="lp-success" aria-live="polite">
                    <CircleCheck size={56} className="lp-success-icon" aria-hidden="true" />
                    <h1>Application submitted</h1>
                    <p>Thank you, {values.applicantName.split(' ')[0]}. Our team will contact you on your mobile number shortly.</p>
                    <p className="lp-success-id">Your application ID: <strong>{leadId}</strong></p>
                    <p className="lp-success-redirect">Taking you to surjitfinance.com in {countdown} second{countdown === 1 ? '' : 's'}…</p>
                    <a className="lp-btn primary" href={REDIRECT_URL}>Continue to surjitfinance.com <ArrowRight size={18} aria-hidden="true" /></a>
                </main>
            </div>
        );
    }

    const err = (f) => errors[f];

    return (
        <div className="lp-page">
            <header className="lp-header">
                <img src={logo} alt="Surjit Finance" className="lp-logo" />
            </header>

            <main className="lp-main">
                <section className="lp-intro" aria-labelledby="lp-heading">
                    <h1 id="lp-heading">Business loans for shop owners</h1>
                    <p className="lp-lead">Apply in two simple steps. Our team reviews every application and will call you to take it forward.</p>
                    <ul className="lp-points">
                        <li><Clock size={20} aria-hidden="true" /><span>Quick online application</span></li>
                        <li><CalendarClock size={20} aria-hidden="true" /><span>Tenure from 2 to 12 months</span></li>
                        <li><Wallet size={20} aria-hidden="true" /><span>Daily, weekly or bi-weekly EMIs</span></li>
                        <li><ShieldCheck size={20} aria-hidden="true" /><span>Your documents are encrypted and seen only by authorised staff</span></li>
                    </ul>
                </section>

                <section className="lp-card" ref={formTopRef} aria-label="Loan application form">
                    <ol className="lp-steps" aria-label="Application progress">
                        {STEPS.map((s) => (
                            <li key={s.n} className={`lp-step ${step === s.n ? 'current' : ''} ${step > s.n ? 'done' : ''}`} aria-current={step === s.n ? 'step' : undefined}>
                                <span className="lp-step-dot">{step > s.n ? <CircleCheck size={18} aria-hidden="true" /> : s.n}</span>
                                <span className="lp-step-text"><small>Step {s.n} of 2</small>{s.title}</span>
                            </li>
                        ))}
                    </ol>

                    <form onSubmit={onSubmit} noValidate>
                        {/* Honeypot: invisible to people, tempting to bots. */}
                        <div className="lp-hp" aria-hidden="true">
                            <label htmlFor="lp-website">Website</label>
                            <input id="lp-website" type="text" tabIndex={-1} autoComplete="off" value={values.website} onChange={set('website')} />
                        </div>

                        {step === 1 && (
                            <fieldset className="lp-fieldset" disabled={submitting}>
                                <legend className="lp-legend">Personal &amp; Loan Details</legend>
                                <div className="lp-grid">
                                    <Field id="lp-applicantName" label="Full Name (as on PAN)" error={err('applicantName')}>
                                        <input id="lp-applicantName" type="text" autoComplete="name" maxLength={100} value={values.applicantName} onChange={set('applicantName')} aria-invalid={!!err('applicantName')} aria-describedby={describedBy('lp-applicantName', err('applicantName'))} />
                                    </Field>

                                    <Field id="lp-mobile" label="Mobile Number" error={err('mobile')} hint="We will call you on this number">
                                        <div className="lp-prefix">
                                            <span aria-hidden="true">+91</span>
                                            <input id="lp-mobile" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} value={values.mobile} onChange={set('mobile')} aria-invalid={!!err('mobile')} aria-describedby={describedBy('lp-mobile', err('mobile'), true)} />
                                        </div>
                                    </Field>

                                    <FileField id="lp-aadhaarDoc" label="Aadhaar Card" kinds={DOCUMENT_KINDS} file={files.aadhaarDoc} error={err('aadhaarDoc')} onChange={setFile('aadhaarDoc')} disabled={submitting} hint="Front side, or both sides in one PDF · JPG, PNG, PDF · up to 5 MB" />

                                    <FileField id="lp-panDoc" label="PAN Card" kinds={DOCUMENT_KINDS} file={files.panDoc} error={err('panDoc')} onChange={setFile('panDoc')} disabled={submitting} />

                                    <Field id="lp-city" label="City" error={err('city')}>
                                        <input id="lp-city" type="text" autoComplete="address-level2" maxLength={60} value={values.city} onChange={set('city')} aria-invalid={!!err('city')} aria-describedby={describedBy('lp-city', err('city'))} />
                                    </Field>

                                    <Field id="lp-pinCode" label="PIN Code" error={err('pinCode')}>
                                        <input id="lp-pinCode" type="text" inputMode="numeric" autoComplete="postal-code" maxLength={6} value={values.pinCode} onChange={set('pinCode')} aria-invalid={!!err('pinCode')} aria-describedby={describedBy('lp-pinCode', err('pinCode'))} />
                                    </Field>

                                    <Field id="lp-loanAmount" label="Loan Amount Required" error={err('loanAmount')} hint={values.loanAmount ? `₹${formatRupees(Number(values.loanAmount))}` : 'In rupees'}>
                                        <div className="lp-prefix">
                                            <span aria-hidden="true">₹</span>
                                            <input id="lp-loanAmount" type="text" inputMode="numeric" autoComplete="off" value={values.loanAmount} onChange={set('loanAmount')} aria-invalid={!!err('loanAmount')} aria-describedby={describedBy('lp-loanAmount', err('loanAmount'), true)} />
                                        </div>
                                    </Field>

                                    <Field id="lp-tenureMonths" label="Tenure" error={err('tenureMonths')}>
                                        <select id="lp-tenureMonths" value={values.tenureMonths} onChange={set('tenureMonths')} aria-invalid={!!err('tenureMonths')} aria-describedby={describedBy('lp-tenureMonths', err('tenureMonths'))}>
                                            <option value="">Select tenure</option>
                                            {TENURE_OPTIONS.map((m) => <option key={m} value={m}>{m} months</option>)}
                                        </select>
                                    </Field>

                                    <Field id="lp-emiFrequency" label="Preferred EMI Frequency" error={err('emiFrequency')}>
                                        <select id="lp-emiFrequency" name="emiFrequency" value={values.emiFrequency} onChange={set('emiFrequency')} aria-invalid={!!err('emiFrequency')} aria-describedby={describedBy('lp-emiFrequency', err('emiFrequency'))}>
                                            <option value="">Select EMI frequency</option>
                                            {EMI_FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                                        </select>
                                    </Field>
                                </div>

                                <div className="lp-actions single">
                                    <button type="button" className="lp-btn primary" onClick={onContinue}>
                                        Continue <ArrowRight size={18} aria-hidden="true" />
                                    </button>
                                </div>
                            </fieldset>
                        )}

                        {step === 2 && (
                            <fieldset className="lp-fieldset" disabled={submitting}>
                                <legend className="lp-legend">Shop Details</legend>
                                <div className="lp-grid">
                                    <Field id="lp-shopName" label="Shop Name" className="lp-span" error={err('shopName')}>
                                        <input id="lp-shopName" type="text" autoComplete="organization" maxLength={120} value={values.shopName} onChange={set('shopName')} aria-invalid={!!err('shopName')} aria-describedby={describedBy('lp-shopName', err('shopName'))} />
                                    </Field>
                                    <FileField id="lp-shopImage" label="Shop Image" kinds={IMAGE_KINDS} file={files.shopImage} error={err('shopImage')} onChange={setFile('shopImage')} disabled={submitting} hint="A clear photo of your shop front · JPG, PNG · up to 5 MB" />

                                    <FileField id="lp-registrationDoc" label="Udyam / GST Certificate" kinds={DOCUMENT_KINDS} file={files.registrationDoc} error={err('registrationDoc')} onChange={setFile('registrationDoc')} disabled={submitting} />
                                </div>

                                <div className={`lp-consent ${err('consent') ? 'has-error' : ''}`}>
                                    <label htmlFor="lp-consent">
                                        <input id="lp-consent" type="checkbox" checked={values.consent} onChange={set('consent')} aria-invalid={!!err('consent')} aria-describedby={err('consent') ? 'lp-consent-error' : undefined} />
                                        <span>
                                            I agree that Surjit Finance may collect, store and use the details and documents I have provided, including my Aadhaar and PAN,
                                            to verify my identity, assess this loan application and contact me about it, as described in the{' '}
                                            <a href="/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy Policy</a> and{' '}
                                            <a href="/terms-and-conditions" target="_blank" rel="noopener noreferrer">Terms &amp; Conditions</a>.
                                        </span>
                                    </label>
                                    {err('consent') && <p className="lp-error" id="lp-consent-error" role="alert">{err('consent')}</p>}
                                </div>

                                {submitting && (
                                    <div className="lp-upload" role="status" aria-live="polite">
                                        <span>{progress < 100 ? `Uploading your documents… ${progress}%` : 'Saving your application…'}</span>
                                        <span className="lp-upload-bar" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                                            <span style={{ width: `${progress}%` }} />
                                        </span>
                                    </div>
                                )}

                                <div className="lp-actions">
                                    <button type="button" className="lp-btn ghost" onClick={onBack} disabled={submitting}>
                                        <ArrowLeft size={18} aria-hidden="true" /> Back
                                    </button>
                                    <button type="submit" className="lp-btn primary" disabled={submitting} aria-busy={submitting}>
                                        {submitting ? <><LoaderCircle size={18} className="lp-spin" aria-hidden="true" /> Submitting…</> : 'Submit Application'}
                                    </button>
                                </div>
                            </fieldset>
                        )}

                        {formError && (
                            <div className="lp-form-error" role="alert">
                                <CircleAlert size={18} aria-hidden="true" /><span>{formError}</span>
                            </div>
                        )}
                    </form>
                </section>
            </main>

            <footer className="lp-footer">
                <span>© {new Date().getFullYear()} Surjit Finance. All rights reserved.</span>
                <span className="lp-footer-links">
                    <a href="/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>
                    <a href="/terms-and-conditions" target="_blank" rel="noopener noreferrer">Terms &amp; Conditions</a>
                </span>
            </footer>
        </div>
    );
};

export default CampaignLoanApplication;
