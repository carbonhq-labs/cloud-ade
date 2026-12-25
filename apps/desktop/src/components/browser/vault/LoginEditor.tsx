import { Eye, EyeOff } from "lucide-react";
import { useId, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import type { SavedLogin } from "@/lib/passwords";
import { PROVIDERS, saveLogin } from "@/lib/vault";

const PASSWORD = "Password";

/// Adds a login, or edits `login`. Values are read off the form once, on Save:
/// a typed password never enters React state.
export default function LoginEditor({ login, site, onSaved, onCancel }: {
  login: SavedLogin | null;
  /// The page on screen, to start a new one from.
  site?: { url: string; title: string };
  onSaved: (id: string) => void;
  onCancel: () => void;
}) {
  const [provider, setProvider] = useState(login?.provider ?? PASSWORD);
  const [dropCode, setDropCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const signsIn = provider === PASSWORD;

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    const text = (name: string) => String(typed.get(name) ?? "");
    setBusy(true);
    setProblem(null);
    void saveLogin({
      id: login?.id ?? null,
      title: text("title"),
      url: text("url"),
      username: text("username"),
      password: signsIn ? text("password") || null : null,
      provider: signsIn ? null : provider,
      setup: text("setup") || (dropCode ? "" : null),
    })
      .then(onSaved)
      .catch((error: unknown) => {
        setProblem(String(error));
        setBusy(false);
      });
  };

  return (
    <form onSubmit={save} autoComplete="off" aria-label={login ? "Edit login" : "New login"} className="flex min-h-0 flex-1 flex-col">
      <h3 className="flex h-11 shrink-0 items-center px-4 text-ui font-medium">{login ? "Edit login" : "New login"}</h3>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4">
        <Field label="Website" name="url" defaultValue={login ? login.url || login.origin : site?.url} placeholder="example.com" autoFocus={!login && !site} required />
        <Field label="Name" name="title" defaultValue={login?.title ?? site?.title} placeholder="Optional" />
        <div className="space-y-1">
          <span className="text-xs text-muted-foreground">Sign in with</span>
          <SelectField label="Sign in with" value={provider} className="w-full" onChange={setProvider}
            options={[PASSWORD, ...PROVIDERS].map((value) => ({ value, label: value }))} />
        </div>
        <Field label={signsIn ? "Username" : "Account"} name="username" defaultValue={login?.username} placeholder={signsIn ? "" : "Optional"} autoFocus={!login && !!site} />
        {signsIn && <SecretField label="Password" name="password" placeholder={login && !login.provider ? "Unchanged" : ""} />}
        <SecretField label="Two-factor setup key" name="setup"
          placeholder={login?.hasCode && !dropCode ? "Unchanged" : "Optional"}
          note={login?.hasCode && !dropCode
            ? <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setDropCode(true)}>Remove the code</button>
            : "Where a site shows a QR code, choose to enter a key by hand and paste it here."} />
        {problem && <p role="alert" className="text-ui text-destructive">{problem}</p>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-foreground/8 px-4 py-2.5">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy}>Save</Button>
      </div>
    </form>
  );
}

function Field({ label, note, trailing, ...input }: { label: string; note?: ReactNode; trailing?: ReactNode } & ComponentProps<typeof Input>) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{label}</label>
      <div className="relative">
        <Input id={id} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" className={trailing ? "pr-9" : undefined} {...input} />
        {trailing}
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

function SecretField({ label, ...field }: ComponentProps<typeof Field>) {
  const [shown, setShown] = useState(false);
  return (
    <Field {...field} label={label} type={shown ? "text" : "password"} autoComplete="new-password" trailing={
      <Button type="button" variant="ghost" size="icon-xs" className="absolute top-1 right-1.5"
        aria-label={`${shown ? "Hide" : "Show"} ${label.toLowerCase()}`} onClick={() => setShown(!shown)}>
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    } />
  );
}
