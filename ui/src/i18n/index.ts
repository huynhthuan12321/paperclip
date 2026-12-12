import i18n, { type InitOptions, type TOptions } from "i18next";
import { initReactI18next, useTranslation as useReactI18nextTranslation } from "react-i18next";

import { DEFAULT_LOCALE, i18nextResources, supportedLocales } from "./locales";

export const LOCALE_STORAGE_KEY = "paperclip.locale";
const LOCALE_META_NAME = "paperclip-ui-locale";

/**
 * Picks the UI language: a per-browser choice saved under `paperclip.locale`
 * wins, then the operator default the server injects from
 * `PAPERCLIP_UI_LOCALE`, then English.
 */
export function resolveInitialLocale(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
  storage: Pick<Storage, "getItem"> | undefined = typeof window === "undefined" ? undefined : window.localStorage,
): string {
  const candidates: Array<string | null | undefined> = [];
  try {
    candidates.push(storage?.getItem(LOCALE_STORAGE_KEY));
  } catch {
    // Storage can be unavailable (privacy mode); fall through to the server default.
  }
  candidates.push(doc?.querySelector(`meta[name="${LOCALE_META_NAME}"]`)?.getAttribute("content"));
  for (const candidate of candidates) {
    const locale = candidate?.trim();
    if (locale && supportedLocales.includes(locale)) return locale;
  }
  return DEFAULT_LOCALE;
}

const initialLocale = resolveInitialLocale();
if (typeof document !== "undefined") document.documentElement.lang = initialLocale;

const i18nextOptions: InitOptions = {
  resources: i18nextResources,
  lng: initialLocale,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: supportedLocales,
  defaultNS: "translation",
  interpolation: { escapeValue: false },
  returnObjects: false,
  initAsync: false,
};

void i18n.use(initReactI18next).init(i18nextOptions).catch((error: unknown) => {
  console.error("Failed to initialize i18next", error);
});

export function t(key: string, options: TOptions = {}) {
  return i18n.t(key, options);
}

export const useTranslation = useReactI18nextTranslation;
export { i18n };
