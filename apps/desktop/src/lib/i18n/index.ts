import { useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";

export const languages = {
  en: "English",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  de: "Deutsch",
  "pt-PT": "Português (Portugal)",
  "zh-Hans": "简体中文",
  ja: "日本語",
} as const;

export type Language = keyof typeof languages;
type Catalog = Record<string, string>;
const storageKey = "carbon.language";
const changed = channel<void>();
export const onLanguageChange = changed.subscribe;
let current: Language = "en";
let translator = createTranslator({});
let revision = 0;

function supported(value: unknown): value is Language {
  return typeof value === "string" && Object.hasOwn(languages, value);
}

export function savedLanguage() {
  const saved = readLocalStorage<unknown>(storageKey, null);
  return supported(saved) ? saved : undefined;
}

export function deviceLanguage(tag: string): Language | undefined {
  try {
    const locale = new Intl.Locale(tag.replaceAll("_", "-"));
    if (locale.language === "zh") return locale.maximize().script === "Hans" ? "zh-Hans" : undefined;
    if (locale.language === "pt") return "pt-PT";
    if (supported(locale.language) && locale.language !== "en") return locale.language;
  } catch {
    return undefined;
  }
}

export function language() {
  return current;
}

export function displayLocale(english?: string) {
  return current === "en" ? english : current;
}

export function dateFormatter(english: string | undefined, options: Intl.DateTimeFormatOptions) {
  let locale = displayLocale(english);
  let formatter = new Intl.DateTimeFormat(locale, options);
  return (value: number | Date) => {
    const next = displayLocale(english);
    if (locale !== next) {
      locale = next;
      formatter = new Intl.DateTimeFormat(locale, options);
    }
    return formatter.format(value);
  };
}

export function useLanguage() {
  return useSyncExternalStore(changed.subscribe, language, language);
}

function createTranslator(catalog: Catalog) {
  return (key: string, ...values: unknown[]) => {
    const text = Object.hasOwn(catalog, key) ? catalog[key] : key;
    return values.length ? text.replace(/\{\{(\d+)\}\}/g, (_, i) => String(values[Number(i)])) : text;
  };
}

export function translate(key: string, ...values: unknown[]) {
  return translator(key, ...values);
}

const getTranslator = () => translator;

export function useTranslate() {
  return useSyncExternalStore(changed.subscribe, getTranslator, getTranslator);
}

// Load only the chosen catalog. A slower earlier selection must never undo a later one.
export async function setLanguage(next: Language, remember = true) {
  const request = ++revision;
  let messages: Catalog = {};
  if (next !== "en") {
    try {
      messages = (await import(`./catalogs/${next}.json`)).default;
    } catch {
      return false;
    }
  }
  if (request !== revision) return false;
  const previous = current;
  current = next;
  if (previous !== next) translator = createTranslator(messages);
  if (remember) writeLocalStorage(storageKey, next);
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (previous !== next) changed.emit();
  return true;
}

export function finishLanguageChoice() {
  if (!savedLanguage()) writeLocalStorage(storageKey, current);
}
