import { t } from './i18n';

/** A picked file's contents as base64 text (no "data:...;base64," prefix), for the JSON upload endpoints. */
export const readFileAsBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error(t('The file could not be read.')));
    reader.readAsDataURL(file);
  });
