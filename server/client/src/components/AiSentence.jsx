import { t } from '../i18n';
import { networkMessage } from '../api';

/** What to tell the user for each way the AI can fail. Never invented output: the feature says what happened and what to do instead. */
export function aiErrorText(code, retryAfter) {
  switch (code) {
    case 'ai_disabled':
      return t(
        'The AI assistant is off on this server, so this feature is not available. Use the normal pages instead.',
      );
    case 'ai_rate_limited':
      return t('You are asking the assistant too fast. Try again in {n} seconds.', { n: retryAfter ?? 30 });
    case 'ai_timeout':
      return t('The assistant took too long to answer. Try again.');
    case 'ai_bad_output':
      return t('The assistant gave an answer we could not use, so we are not showing it. Try again.');
    case 'network':
      return networkMessage();
    case 'unauthorized':
      return t('Please sign in again.');
    default:
      return t('The assistant is unavailable right now. Try again in a moment.');
  }
}

/** A visible, labelled AI error (off, rate limited, timeout, bad output, unavailable). */
export function AiNotice({ code, retryAfter, className = '' }) {
  return (
    <p className={`ai-notice small ${className}`} role="status">
      <span className={`badge ${code === 'ai_disabled' ? '' : 'warn'}`} style={{ marginInlineEnd: 8 }}>
        {code === 'ai_disabled' ? t('AI is off') : t('AI problem')}
      </span>
      {aiErrorText(code, retryAfter)}
    </p>
  );
}

/** Shows an AI-written sentence with a visible label, or a short waiting note while it is being written. Renders nothing when there is none. */
export default function AiSentence({ state, className = '' }) {
  if (state.loading)
    return (
      <p className={`small muted ${className}`} role="status">
        {t('Asking the AI to explain… this can take a few seconds.')}
      </p>
    );
  if (state.error)
    return <AiNotice code={state.error.code} retryAfter={state.error.retryAfter} className={className} />;
  if (!state.sentence) return null;
  return (
    <p className={className}>
      <span className="badge navy" style={{ marginInlineEnd: 8 }}>
        {t('AI-written')}
      </span>
      {state.sentence}
    </p>
  );
}
