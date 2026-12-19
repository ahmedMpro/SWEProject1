import { useRef, useState } from 'react';
import { Modal, Field } from './ui';
import { t, tn } from '../i18n';

const isText = (f) => !f.type || ['text', 'textarea', 'email', 'tel'].includes(f.type);
const isNum = (f) => f.type === 'number';

/** Returns an error message for one field, or '' when it is valid. */
export function fieldError(f, val, all) {
  const blank = val === '' || val == null || (typeof val === 'string' && val.trim() === '');
  if (f.type === 'checkbox') return '';
  if (blank) return f.required ? t('{label} is required', { label: f.label }) : '';
  if (isNum(f)) {
    const n = Number(val);
    if (!Number.isFinite(n)) return t('{label} must be a number', { label: f.label });
    if (f.int && !Number.isInteger(n)) return t('{label} must be a whole number', { label: f.label });
    if (f.min != null && n < f.min) return t('{label} must be at least {n}', { label: f.label, n: f.min });
    if (f.max != null && n > f.max) return t('{label} must be at most {n}', { label: f.label, n: f.max });
  }
  if (isText(f) && typeof val === 'string') {
    const v = val.trim();
    if (f.minLength && v.length < f.minLength)
      return t('{label} must be at least {n} characters', { label: f.label, n: f.minLength });
    if (f.max != null && v.length > f.max)
      return t('{label} must be at most {n} characters', { label: f.label, n: f.max });
    if (f.pattern && !f.pattern.test(v))
      return f.patternMsg || t('{label} is not in the expected format', { label: f.label });
  }
  return f.validate ? f.validate(val, all) || '' : '';
}

/**
 * Generic form dialog with inline, per-field validation.
 * `fields`: [{key,label,type,options,hint,required,min,max,int,step,placeholder,pattern,patternMsg,minLength,validate}]
 *   - number fields: `min`/`max` bound the value, `int` demands a whole number
 *   - text fields: `max` is the maximum length
 *   - `validate(value, allValues)` returns a message for custom rules
 *   - selects: `options` may be a function of the current values (a stop list that depends on the chosen route), and
 *     `clears: ['key']` empties those fields when this one changes
 * `validate(values)` on the form returns `{ key: message }` for cross-field rules.
 */
export default function FormModal({
  title,
  fields,
  initial = {},
  submitLabel,
  onSubmit,
  onClose,
  note,
  children,
  validate,
}) {
  const [v, setV] = useState(() =>
    Object.fromEntries(
      fields.map((f) => [
        f.key,
        initial[f.key] ??
          (f.type === 'checkbox'
            ? false
            : f.noBlank
              ? ((typeof f.options === 'function' ? f.options(initial) : f.options)[0]?.value ?? '')
              : ''),
      ]),
    ),
  );
  const [errs, setErrs] = useState({});
  const [touched, setTouched] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const formRef = useRef(null);

  const check = (vals) => {
    const out = {};
    for (const f of fields) {
      const m = fieldError(f, vals[f.key], vals);
      if (m) out[f.key] = m;
    }
    if (validate) for (const [k, m] of Object.entries(validate(vals) || {})) if (m && !out[k]) out[k] = m;
    return out;
  };
  const set = (k, val) =>
    setV((x) => {
      const next = { ...x, [k]: val };
      for (const c of fields.find((f) => f.key === k)?.clears ?? []) next[c] = '';
      // re-validate live once the user has touched the field (or any error is showing)
      if (touched[k] || errs[k]) setErrs(check(next));
      return next;
    });
  const blur = (k) => {
    setTouched((t) => ({ ...t, [k]: true }));
    setErrs(check(v));
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const found = check(v);
    setErrs(found);
    setTouched(Object.fromEntries(fields.map((f) => [f.key, true])));
    const firstBad = fields.find((f) => found[f.key]);
    if (firstBad) {
      formRef.current?.querySelector(`#f-${firstBad.key}`)?.focus();
      return;
    }
    const out = {};
    for (const f of fields) {
      let x = v[f.key];
      if (f.type === 'number' || f.type === 'select-number') x = x === '' || x == null ? null : Number(x);
      else if (typeof x === 'string' && isText(f)) x = x.trim();
      out[f.key] = x;
    }
    setBusy(true);
    try {
      await onSubmit(out);
      onClose();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };
  const shown = (k) => (touched[k] || errs[k]) && errs[k];
  const count = Object.values(errs).filter(Boolean).length;

  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <form onSubmit={submit} className="stack" noValidate ref={formRef}>
        {note && <p className="small muted">{note}</p>}
        <div className="form-grid">
          {fields.map((f) => {
            const id = `f-${f.key}`;
            const msg = shown(f.key) || '';
            const aria = {
              'aria-invalid': msg ? true : undefined,
              'aria-describedby': msg ? `${id}-err` : undefined,
              'aria-required': f.required || undefined,
            };
            if (f.type === 'checkbox')
              return (
                <label key={f.key} className="check" style={{ alignSelf: 'end' }}>
                  <input id={id} type="checkbox" checked={!!v[f.key]} onChange={(e) => set(f.key, e.target.checked)} />
                  {f.label}
                </label>
              );
            return (
              <div key={f.key} style={f.wide || f.type === 'textarea' ? { gridColumn: '1 / -1' } : undefined}>
                <Field label={f.label + (f.required ? ' *' : '')} id={id} hint={f.hint} error={msg}>
                  {f.type === 'textarea' ? (
                    <textarea
                      id={id}
                      className="input"
                      value={v[f.key]}
                      onChange={(e) => set(f.key, e.target.value)}
                      onBlur={() => blur(f.key)}
                      maxLength={f.max ? f.max * 2 : undefined}
                      {...aria}
                    />
                  ) : f.type === 'select' || f.type === 'select-number' ? (
                    <select
                      id={id}
                      className="input"
                      value={v[f.key] ?? ''}
                      onChange={(e) => set(f.key, e.target.value)}
                      onBlur={() => blur(f.key)}
                      {...aria}
                    >
                      {!f.noBlank && <option value="">{f.blank ?? t('— none —')}</option>}
                      {(typeof f.options === 'function' ? f.options(v) : f.options).map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={id}
                      className="input"
                      type={f.type || 'text'}
                      value={v[f.key]}
                      onChange={(e) =>
                        set(f.key, f.digitsOnly ? e.target.value.replace(/\D/g, '').slice(0, f.max) : e.target.value)
                      }
                      onBlur={() => blur(f.key)}
                      min={isNum(f) ? f.min : undefined}
                      max={isNum(f) ? f.max : undefined}
                      step={f.step ?? (isNum(f) && f.int ? 1 : undefined)}
                      inputMode={isNum(f) ? 'decimal' : f.digitsOnly ? 'numeric' : undefined}
                      maxLength={isText(f) && f.max ? (f.digitsOnly ? f.max : f.max * 2) : undefined}
                      placeholder={f.placeholder}
                      {...aria}
                    />
                  )}
                </Field>
              </div>
            );
          })}
        </div>
        {children}
        {count > 0 && (
          <div className="alert error" role="alert">
            {t('Please fix {n} before saving.', { n: tn(count, '{n} field', '{n} fields') })}
          </div>
        )}
        {err && (
          <div className="alert error" role="alert">
            {err}
          </div>
        )}
        <div className="foot">
          <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>
            {t('Cancel')}
          </button>
          <button className="btn" disabled={busy}>
            {busy ? t('Saving…') : (submitLabel ?? t('Save'))}
          </button>
        </div>
      </form>
    </Modal>
  );
}
