import { setTheme, useTheme } from '../theme';
import { t } from '../i18n';

const OPTIONS = [
  ['light', 'Light'],
  ['dark', 'Dark'],
];

/** Light / Dark switch. Until one is chosen the OS preference applies, and that one shows as pressed. */
export default function ThemeSwitch() {
  const saved = useTheme();
  const mode =
    saved === 'auto' ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : saved;
  return (
    <div className="seg theme-seg" role="group" aria-label={t('Theme')}>
      {OPTIONS.map(([k, label]) => (
        <button key={k} type="button" aria-pressed={mode === k} onClick={() => setTheme(k)}>
          {t(label)}
        </button>
      ))}
    </div>
  );
}
