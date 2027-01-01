import { useState } from "react";
import { Languages } from "lucide-react";
import { deviceLanguage, languages, savedLanguage, setLanguage, useLanguage, useTranslate, type Language } from "@/lib/i18n";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";

const prompts = {
  fr: ["Utiliser Carbon en français ?", "Passer au français"],
  es: ["¿Usar Carbon en español?", "Cambiar a español"],
  it: ["Vuoi usare Carbon in italiano?", "Passa all’italiano"],
  de: ["Carbon auf Deutsch verwenden?", "Auf Deutsch wechseln"],
  "pt-PT": ["Quer usar o Carbon em português?", "Mudar para português"],
  "zh-Hans": ["使用简体中文显示 Carbon？", "切换到简体中文"],
  ja: ["Carbon を日本語で使いますか？", "日本語に切り替える"],
};

const options = (Object.keys(languages) as Language[]).map(value => ({ value, label: languages[value] }));

function useChoice() {
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(false);
  const suggested = picked || savedLanguage() || language !== "en" ? undefined : deviceLanguage(navigator.language);
  const choose = async (value: Language) => {
    const loaded = await setLanguage(value);
    if (loaded) setPicked(true);
    setFailed(!loaded);
  };
  return { language, choose, suggested, failed };
}

export function LanguagePicker({ onboarding = false }: { onboarding?: boolean }) {
  const tr = useTranslate();
  const { language, choose, suggested, failed } = useChoice();
  return <div className="flex min-w-0 flex-wrap items-center justify-center gap-2">
    <SelectField label={tr("Language")} value={language} options={options} onChange={choose}
      size="sm" variant={onboarding ? "ghost" : "outline"}
      triggerContent={onboarding ? <><Languages />{languages[language]}</> : undefined} />
    {onboarding && suggested && suggested !== "en" &&
      <Button lang={suggested} variant="secondary" size="sm" onClick={() => choose(suggested)}>{prompts[suggested][1]}</Button>}
    {failed && <span role="alert">{tr("Couldn’t load this language. Please try again.")}</span>}
  </div>;
}

export function LanguageSuggestion() {
  const { choose, suggested, failed } = useChoice();
  if (!suggested || suggested === "en") return null;
  const [title, action] = prompts[suggested];
  return <AlertDialog open onOpenChange={open => { if (!open) void choose("en"); }}>
    <AlertDialogContent className="w-[calc(100%-2rem)]">
      <AlertDialogHeader>
        <AlertDialogTitle lang={suggested}>{title}</AlertDialogTitle>
        <AlertDialogDescription>Switch Carbon to {languages[suggested]}? You can change the language in Settings.</AlertDialogDescription>
        {failed && <p role="alert">Couldn’t load this language. Please try again.</p>}
      </AlertDialogHeader>
      <AlertDialogFooter className="flex-wrap">
        <AlertDialogCancel>Keep English</AlertDialogCancel>
        <AlertDialogAction lang={suggested} onClick={event => {
          event.preventDefault();
          void choose(suggested);
        }}>{action}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
