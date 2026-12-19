import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { zh, type MessageKey } from "./zh.js";
import { en } from "./en.js";

export type Locale = "en" | "zh";
export type TranslateVars = Record<string, string | number | null | undefined>;
export type TranslateFn = (key: MessageKey, vars?: TranslateVars) => string;

const STORAGE_KEY = "alt-review-locale";

function normalizeLocale(value: string | null | undefined): Locale | null {
  if (!value) return null;
  const lower = value.toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-")) return "zh";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  return null;
}

export function resolveInitialLocale(): Locale {
  if (typeof window === "undefined") return "en";
  try {
    const fromQuery = new URLSearchParams(window.location.search).get("lang");
    const queryLocale = normalizeLocale(fromQuery);
    if (queryLocale) return queryLocale;
  } catch {
    // ignore malformed URLs
  }
  try {
    const stored = normalizeLocale(window.localStorage.getItem(STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // ignore storage access errors
  }
  try {
    const nav = normalizeLocale(window.navigator.language);
    if (nav === "zh") return "zh";
  } catch {
    // ignore navigator access errors
  }
  return "en";
}

let currentLocale: Locale = resolveInitialLocale();

export function getLocale(): Locale {
  return currentLocale;
}

function format(template: string, vars?: TranslateVars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== null && vars[key] !== undefined
      ? String(vars[key])
      : match,
  );
}

function lookup(locale: Locale, key: MessageKey, vars?: TranslateVars): string {
  const table: Record<string, string> = locale === "zh" ? zh : en;
  const template = table[key];
  if (template === undefined) return key;
  return format(template, vars);
}

export function translate(key: MessageKey, vars?: TranslateVars): string {
  return lookup(currentLocale, key, vars);
}

function applyDocumentLocale(locale: Locale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }
}

function persistLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // ignore storage quota / privacy-mode errors
  }
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has("lang")) {
      url.searchParams.set("lang", locale);
      window.history.replaceState(window.history.state, "", url.toString());
    }
  } catch {
    // ignore history errors
  }
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslateFn;
}

const I18nContext = createContext<I18nContextValue>({
  locale: currentLocale,
  setLocale: () => {},
  t: (key, vars) => lookup(currentLocale, key, vars),
});

export const I18nProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const initial = resolveInitialLocale();
    currentLocale = initial;
    return initial;
  });

  const setLocale = useCallback((next: Locale) => {
    currentLocale = next;
    applyDocumentLocale(next);
    persistLocale(next);
    setLocaleState(next);
  }, []);

  useEffect(() => {
    currentLocale = locale;
    applyDocumentLocale(locale);
  }, [locale]);

  // Keep t referentially stable so React.memo children and useCallback closures do not
  // need locale in every dependency list; translate() reads the current locale at call time.
  const t = useCallback<TranslateFn>((key, vars) => translate(key, vars), []);

  const value = useMemo<I18nContextValue>(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export type { MessageKey };
export { zh, en };
