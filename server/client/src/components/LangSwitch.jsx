import { setLang, useLang, t } from '../i18n';

/** Shows the language you would switch TO, in that language. */
export default function LangSwitch({ className = 'btn sm secondary' }) {
  const lang = useLang();
  const next = lang === 'ar' ? 'en' : 'ar';
  return (
    <button
      type="button"
      className={className}
      onClick={() => setLang(next)}
      lang={next}
      aria-label={t('Switch language')}
      title={t('Switch language')}
    >
      {next === 'en' ? 'English' : 'العربية'}
    </button>
  );
}
