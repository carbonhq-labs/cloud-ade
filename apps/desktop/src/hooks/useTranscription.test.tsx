// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AnnotationPill from "@/components/chat/AnnotationPill";
import DictateControl from "@/components/composer/DictateControl";
import QuestionRequest from "@/components/chat/QuestionRequest";
import SecretRequest from "@/components/chat/SecretRequest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { questionDrafts } from "@/lib/questionDrafts";
import { invoke } from "@/lib/transport";
import { appendToDraft, readDraft, writeDraft } from "./useDraft";
import { questions } from "./useQuestionComposer";
import { useRecorder } from "./useTranscription";

vi.mock("@/components/ShortcutKeys", () => ({ default: () => null }));
vi.mock("@/lib/sound", () => ({ playDictationSound: vi.fn() }));
vi.mock("@/lib/transport", () => ({ invoke: vi.fn(), listen: async () => () => {} }));

const session = "thread";
const answer = () => questions.answerFor(session)!;
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let recorder: ReturnType<typeof useRecorder>;
const message = vi.fn();

function Recorder() {
  recorder = useRecorder({
    target: session, onMessage: message, onNeedsModel: vi.fn(),
    onText: (text, id) => appendToDraft(id, text),
  });
  return <TooltipProvider><DictateControl state={recorder.state} level={recorder.level}
    savedAudio={recorder.savedAudio} onStart={() => void recorder.start()} onStop={recorder.stop}
    onCancel={recorder.cancel} onRetry={recorder.retry} onReveal={vi.fn()} /></TooltipProvider>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.append(container);
  root = createRoot(container);
  writeDraft(session, "Unsent");
  vi.mocked(invoke).mockImplementation(async cmd =>
    cmd === "stop_transcription" ? { kind: "text", value: "spoken" } : null);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  questionDrafts.clear();
  writeDraft(session, "");
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderQuestions() {
  const items = ["Where?", "When?"].map(question => ({
    question, header: null, options: [], freeText: true, multiSelect: false,
  }));
  act(() => root.render(<><Recorder /><QuestionRequest composerId={session}
    requestId="request" questions={items} onAnswer={vi.fn()} /></>));
}

it("dictates into the active answer and keeps edits made while recording", async () => {
  renderQuestions();
  await act(() => recorder.toggle());
  act(() => answer().setMessage("typed"));
  await act(() => recorder.toggle());
  expect(readDraft(session)).toBe("Unsent");
  expect(answer().message).toBe("typed spoken");
});

it("never delivers a late answer to the next question or the thread", async () => {
  renderQuestions();
  act(() => answer().setMessage("here"));
  await act(() => recorder.start());
  act(() => answer().submit());
  expect(answer().key).toBe("request/1");
  await act(() => recorder.stop());
  expect(readDraft(session)).toBe("Unsent");
  expect(answer().message).toBe("");
});

function renderSecret() {
  const submit = vi.fn();
  act(() => root.render(<TooltipProvider><Recorder /><SecretRequest
    request={{ id: "request", purpose: "Connect", status: "pending", keepFile: false,
      expiresAt: Date.now() + 60000, target: { kind: "figma_credential" },
      fields: [{ id: "key", label: "Key" }] }}
    onSubmit={submit} onDeny={vi.fn()} /></TooltipProvider>));
  return submit;
}

it("fills only the original secret field without enabling audio recovery", async () => {
  const submit = renderSecret();
  const field = container.querySelector("input")!;
  expect(document.activeElement).toBe(field);
  await act(() => recorder.start());
  await act(() => recorder.stop());
  expect(readDraft(session)).toBe("Unsent");
  expect(field.value).toBe("spoken");
  expect(invoke).toHaveBeenCalledWith("start_transcription", { secret: true });
  await act(async () => container.querySelector("form")!.requestSubmit());
  expect(submit).toHaveBeenCalledWith({ key: "spoken" }, { keepFile: false });
});

it("keeps dictation private when focus moves to the reveal button", async () => {
  renderSecret();
  const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Show Key"]')!;
  act(() => { toggle.focus(); toggle.click(); });
  await act(() => recorder.toggle());
  await act(() => recorder.toggle());
  expect(readDraft(session)).toBe("Unsent");
  expect(invoke).toHaveBeenCalledWith("start_transcription", { secret: true });
  expect(container.querySelector("input")!.value).toBe("spoken");
});

it("remembers the secret field when keyboard focus moves to the mic", async () => {
  renderSecret();
  const mic = container.querySelector<HTMLButtonElement>("[data-dictation-control]")!;
  await act(async () => { mic.focus(); mic.click(); });
  await act(() => recorder.stop());
  expect(readDraft(session)).toBe("Unsent");
  expect(invoke).toHaveBeenCalledWith("start_transcription", { secret: true });
  expect(container.querySelector("input")!.value).toBe("spoken");
});

it("asks for a field when a secret card action has focus", async () => {
  renderSecret();
  const deny = [...container.querySelectorAll("button")].find(button => button.textContent === "Deny")!;
  act(() => deny.focus());
  await act(() => recorder.toggle());
  expect(invoke).not.toHaveBeenCalled();
  expect(message).toHaveBeenLastCalledWith(expect.stringContaining("secret field"));
});

it("updates the submitted value of a standalone question", async () => {
  const send = vi.fn();
  const question = { question: "Where?", header: null, options: [], freeText: true, multiSelect: false };
  act(() => root.render(<><Recorder /><QuestionRequest requestId="inline"
    questions={[question]} onAnswer={send} /></>));
  const field = container.querySelector("textarea")!;
  field.focus();
  await act(() => recorder.start());
  await act(() => recorder.stop());
  expect(readDraft(session)).toBe("Unsent");
  expect(field.value).toBe("spoken");
  await act(async () => container.querySelector("form")!.requestSubmit());
  expect(send).toHaveBeenCalledWith({ "Where?": "spoken" });
});

it("keeps a normal recording in the draft when a card opens", async () => {
  act(() => root.render(<Recorder />));
  await act(() => recorder.start());
  renderQuestions();
  await act(() => recorder.stop());
  expect(readDraft(session)).toBe("Unsent spoken");
  expect(answer().message).toBe("");
});

it("discards a transcript when its secret field has gone away", async () => {
  const view = (open: boolean) => <><Recorder />{open && <textarea data-dictation-field="secret" />}</>;
  act(() => root.render(view(true)));
  container.querySelector("textarea")!.focus();
  await act(() => recorder.toggle());
  act(() => root.render(view(false)));
  await act(() => recorder.toggle());
  expect(readDraft(session)).toBe("Unsent");
  expect(message).toHaveBeenLastCalledWith(expect.stringContaining("discarded"));
});

it("keeps explicit pull request dictation separate from an open question", async () => {
  renderQuestions();
  await act(() => recorder.start("pull"));
  await act(() => recorder.stop());
  expect(readDraft("pull")).toBe("spoken");
  expect(readDraft(session)).toBe("Unsent");
  expect(answer().message).toBe("");
  writeDraft("pull", "");
});

it("keeps an annotation editor open through a retry", async () => {
  const edit = vi.fn();
  act(() => root.render(<><Recorder /><AnnotationPill onEdit={edit}
    items={[{ key: "note", note: "typed", target: { kind: "page" }, url: "", src: null }]} /></>));
  const pill = [...container.querySelectorAll("button")].find(button => button.textContent === "1 annotation")!;
  await act(async () => { pill.focus(); await new Promise(resolve => setTimeout(resolve, 150)); });
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Edit note"]')!.click());
  const field = document.querySelector("textarea")!;
  await act(() => recorder.start());
  vi.mocked(invoke).mockResolvedValueOnce({ kind: "failed", value: { audioPath: "retry.wav", message: "failed" } });
  await act(() => recorder.stop());
  const retry = container.querySelector<HTMLButtonElement>('[aria-label="Transcribe the recording again"]')!;
  vi.mocked(invoke).mockResolvedValueOnce({ kind: "text", value: "spoken" });
  await act(async () => {
    retry.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    if (retry.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))) retry.focus();
    retry.click();
  });
  expect(field.isConnected).toBe(true);
  expect(field.value).toBe("typed spoken");
  act(() => field.blur());
  expect(edit).toHaveBeenCalledWith("note", "typed spoken");
  expect(readDraft(session)).toBe("Unsent");
});
