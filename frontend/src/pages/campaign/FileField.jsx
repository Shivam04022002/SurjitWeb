import { useEffect, useRef, useState } from 'react';
import { Upload, FileText, X, RefreshCw, CheckCircle2 } from 'lucide-react';
import { acceptFor, fileError, formatBytes, FILE_KINDS } from './leadRules';

// One document upload on the campaign form: choose, preview, replace, remove.
//
// A chosen file is checked before it is accepted — name, type, size, and its
// first bytes — so a renamed or oversized file is refused here with a clear
// message instead of failing at submission. The file stays in the browser
// until the whole application is submitted; nothing is uploaded on its own.
const FileField = ({ id, label, hint, kinds, file, error, onChange, disabled, progress }) => {
    const inputRef = useRef(null);
    const [preview, setPreview] = useState('');
    const [checking, setChecking] = useState(false);

    // Image thumbnail from memory; released when the file changes.
    useEffect(() => {
        if (!file || !file.type.startsWith('image/')) { setPreview(''); return undefined; }
        const url = URL.createObjectURL(file);
        setPreview(url);
        return () => URL.revokeObjectURL(url);
    }, [file]);

    const choose = () => { if (!disabled) inputRef.current?.click(); };

    const onPick = async (e) => {
        const picked = e.target.files?.[0];
        e.target.value = ''; // so choosing the same file again still fires
        if (!picked) return;
        setChecking(true);
        try {
            const quick = fileError(picked, kinds, label);
            if (quick) { onChange(null, quick); return; }
            const head = new Uint8Array(await picked.slice(0, 8).arrayBuffer());
            const deep = fileError(picked, kinds, label, head);
            onChange(deep ? null : picked, deep);
        } catch {
            onChange(null, `${label} could not be read — please choose it again`);
        } finally {
            setChecking(false);
        }
    };

    const errorId = `${id}-error`;
    const hintId = `${id}-hint`;
    const types = kinds.map((k) => FILE_KINDS[k].label).join(', ');

    return (
        <div className={`lp-file ${error ? 'has-error' : ''} ${file ? 'has-file' : ''}`}>
            <span className="lp-label" id={`${id}-label`}>{label} <span className="lp-req" aria-hidden="true">*</span></span>
            <input
                ref={inputRef}
                id={id}
                type="file"
                className="lp-visually-hidden"
                accept={acceptFor(kinds)}
                onChange={onPick}
                disabled={disabled}
                aria-labelledby={`${id}-label`}
                aria-describedby={`${hintId}${error ? ` ${errorId}` : ''}`}
                aria-invalid={!!error}
            />

            {!file ? (
                <button type="button" className="lp-drop" onClick={choose} disabled={disabled || checking} aria-describedby={hintId}>
                    <Upload size={22} aria-hidden="true" />
                    <span className="lp-drop-title">{checking ? 'Checking file…' : `Upload ${label}`}</span>
                    <span className="lp-drop-sub" id={hintId}>{hint || `${types} · up to 5 MB`}</span>
                </button>
            ) : (
                <div className="lp-file-card">
                    <div className="lp-file-thumb" aria-hidden="true">
                        {preview ? <img src={preview} alt="" /> : <FileText size={26} />}
                    </div>
                    <div className="lp-file-meta">
                        <span className="lp-file-name" title={file.name}>{file.name}</span>
                        <span className="lp-file-size">
                            <CheckCircle2 size={14} aria-hidden="true" /> {formatBytes(file.size)}
                        </span>
                        {typeof progress === 'number' && (
                            <span className="lp-file-progress" role="progressbar" aria-label={`${label} upload`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                                <span style={{ width: `${progress}%` }} />
                            </span>
                        )}
                    </div>
                    <div className="lp-file-actions">
                        <button type="button" className="lp-icon-btn" onClick={choose} disabled={disabled || checking} aria-label={`Replace ${label}`}>
                            <RefreshCw size={16} aria-hidden="true" /><span>Replace</span>
                        </button>
                        <button type="button" className="lp-icon-btn danger" onClick={() => onChange(null, '')} disabled={disabled} aria-label={`Remove ${label}`}>
                            <X size={16} aria-hidden="true" /><span>Remove</span>
                        </button>
                    </div>
                    <span className="lp-visually-hidden" id={hintId}>{types} up to 5 MB</span>
                </div>
            )}
            {error && <p className="lp-error" id={errorId} role="alert">{error}</p>}
        </div>
    );
};

export default FileField;
