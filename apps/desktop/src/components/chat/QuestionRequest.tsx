import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";
import {
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireProgress,
  QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import { useQuestionComposer } from "@/hooks/useQuestionComposer";
import { questionDrafts, type QuestionDraft } from "@/lib/questionDrafts";
import type { Question } from "@/types/events";

/// The agent asking the reader something, rather than asking to run something.
///
/// Sits where the permission card sits and answers the same way — the harness is
/// blocked on it either way — but it carries no allow or deny. The call is never
/// in question; the filled-in form *is* the answer, and submitting an empty one
/// tells the agent it was ignored.
export default function QuestionRequest({
  requestId,
  composerId,
  questions,
  onAnswer,
  autoFocus = true,
  answered = false,
}: {
  /// What the half-filled form is saved under, so a session switch that
  /// unmounts the card does not take the reader's picks with it.
  requestId: string;
  composerId?: string;
  questions: Question[];
  /// Keyed by each question's verbatim text, because that is the key the
  /// harness matches on. A question the user skipped is absent rather than
  /// empty.
  onAnswer: (answers: Record<string, string>) => void | Promise<boolean>;
  /// Whether the card takes focus on mount. False for a split pane that is
  /// not the focused one — see the effect below.
  autoFocus?: boolean;
  /// Answered from another copy of this card — the task's own, or its Atom's —
  /// and waiting on the decision that retires both.
  answered?: boolean;
}) {
  // One-shot, like the permission card: the reply can only be consumed once, so
  // a second submit during the round trip has nothing to answer.
  const [own, setSent] = useState(false);
  const sent = own || answered;
  const submitting = useRef(false);
  const itemRef = useRef<HTMLFieldSetElement>(null);
  const titleId = useId();
  // The question last sent on with nothing picked, which is what marks it red.
  const [missed, setMissed] = useState<string>();
  const [draft, setDraft] = useState<QuestionDraft>(() =>
    questionDrafts.get(requestId) ?? { picked: {}, text: {} }
  );
  const index = Math.max(0, questions.findIndex(q => q.question === draft.item));
  const active = questions[index];
  const message = draft.text[active?.question] ?? "";
  const picked = draft.picked[active?.question] ?? [];
  const last = index === questions.length - 1;
  const ready = picked.length > 0 || !!(active?.freeText && message.trim());
  const invalid = !ready && missed === active?.question;

  function update(next: QuestionDraft) {
    if (sent || submitting.current) return;
    questionDrafts.set(requestId, next);
    setDraft(next);
  }

  function edit(question: Question, value: string) {
    const name = question.question;
    update({
      ...draft,
      text: { ...draft.text, [name]: value },
      picked: question.multiSelect || !value.trim() ? draft.picked : { ...draft.picked, [name]: [] },
    });
  }

  function pick(question: Question, label: string, checked: boolean) {
    const name = question.question;
    const others = question.multiSelect ? (draft.picked[name] ?? []).filter(v => v !== label) : [];
    update({
      ...draft,
      picked: { ...draft.picked, [name]: checked ? [...others, label] : others },
      text: question.multiSelect ? draft.text : { ...draft.text, [name]: "" },
    });
  }

  async function send(value: QuestionDraft) {
    if (sent || submitting.current) return;
    submitting.current = true;
    setSent(true);
    const delivered = await onAnswer(collectAnswers(value, questions));
    if (delivered === false) {
      submitting.current = false;
      setSent(false);
    }
  }

  function advance(value: QuestionDraft) {
    const next = questions[index + 1];
    if (next) update({ ...value, item: next.question });
    else {
      if (value !== draft) update(value);
      void send(value);
    }
  }

  useQuestionComposer(active?.freeText && !sent ? composerId : undefined, {
    key: requestId + "/" + index,
    message,
    focus: autoFocus && !active?.options.length,
    setMessage: value => edit(active, value),
    submit: () => { if (message.trim()) advance(draft); },
  });

  /// Goes on with what is filled in. An empty question is left through Skip
  /// alone, so here it takes the reader to its first answer instead.
  function proceed() {
    if (ready) return advance(draft);
    setMissed(active.question);
    (answersIn(itemRef.current)[0] ?? itemRef.current)?.focus();
  }

  // Before the controls see the key, or a choice would answer Enter by
  // submitting the form whether or not it is picked.
  function onKeys(event: KeyboardEvent<HTMLFormElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (act(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function act({ key, target, metaKey, ctrlKey, altKey, shiftKey, repeat }: KeyboardEvent<HTMLFormElement>): boolean {
    if (key === "Enter" && (metaKey || ctrlKey) && !altKey && !shiftKey) {
      if (!repeat) proceed();
      return true;
    }
    if (metaKey || ctrlKey || altKey) return false;

    const answers = answersIn(itemRef.current);
    const at = answers.indexOf(target as HTMLElement);
    const typing = target instanceof HTMLTextAreaElement;
    const radio = at >= 0 && !typing && !active.multiSelect;

    if (key === "Enter") {
      // Shift+Enter is the textarea's newline, and a button's Enter its own.
      if (at < 0 || (typing && shiftKey)) return false;
      const filled = typing ? !!message.trim() : target instanceof Element && target.hasAttribute("data-checked");
      if (filled && !repeat) proceed();
      return true;
    }
    if (typing) return false;
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (!answers.length || (at < 0 && target !== itemRef.current)) return false;
      const step = key === "ArrowDown" ? 1 : -1;
      const next = at >= 0 ? answers[(at + step + answers.length) % answers.length]
        : answers.find(el => el.hasAttribute("data-checked")) ?? answers[step > 0 ? 0 : answers.length - 1];
      const choice = !(next instanceof HTMLTextAreaElement);
      // Between two radios the group moves its own pick.
      if (next === target || (radio && choice)) return false;
      next.focus();
      if (choice && !active.multiSelect) next.click();
      return true;
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && !radio) {
      if (repeat) return true;
      if (key === "ArrowLeft" && index > 0) update({ ...draft, item: questions[index - 1].question });
      if (key === "ArrowRight" && !last && ready) advance(draft);
      return true;
    }
    const choice = /^[1-9]$/.test(key) ? answers[Number(key) - 1] : undefined;
    if (!choice || choice instanceof HTMLTextAreaElement) return false;
    if (!repeat) {
      choice.focus();
      choice.click();
    }
    return true;
  }

  // The last question took its focused control with it, so the new one picks
  // focus up. Not on mount, where taking it is `autoFocus`'s say.
  const shown = useRef(active?.question);
  useLayoutEffect(() => {
    if (shown.current === active?.question) return;
    shown.current = active?.question;
    itemRef.current?.focus();
  }, [active]);

  // Focus a choice for the number shortcuts, or the editor for a text-only question.
  const tookFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!autoFocus || !active || tookFocus.current === active.question) return;
    tookFocus.current = active.question;
    answersIn(itemRef.current)[0]?.focus();
  }, [autoFocus, active]);

  if (!active) return null;

  return (
    // Narrower than the transcript it sits in. Options are a few words each, so
    // a full-width row leaves most of itself empty and puts the click target a
    // long way from the text naming it. No card chrome: the choices carry their
    // own borders, and a box around boxes reads as a third surface.
    <div className="question-request max-w-md">
      <form
        noValidate
        data-slot="questionnaire"
        className="flex w-full min-w-0 flex-col gap-3"
        onKeyDownCapture={onKeys}
        onSubmit={event => {
          event.preventDefault();
          proceed();
        }}
      >
        {/* One question needs no "1 of 1". */}
        {questions.length > 1 && <QuestionnaireProgress current={index + 1} total={questions.length} />}

        <QuestionnaireItem key={active.question} ref={itemRef} aria-invalid={invalid || undefined} className="gap-2">
          {/* `header` is deliberately unrendered. It is a chip-sized label the
              model writes alongside the question — "Indentation" over "Tabs or
              spaces?" — which reads as a heading for a section that isn't
              there, and says nothing the question doesn't. Anything a reader
              must see belongs in the question text; `pi/dialog.rs` puts a
              dialog's title there for exactly that reason.

              `whitespace-pre-line` because that text can be two sentences: a
              pi `confirm` carries a short question and the detail under it,
              and run together on one line the detail reads as part of the
              question. */}
          <QuestionnaireTitle id={titleId} className="text-chat font-medium whitespace-pre-line">
            {active.question}
          </QuestionnaireTitle>

          <QuestionnaireChoices
            multiple={active.multiSelect}
            picked={picked}
            onPick={(label, checked) => pick(active, label, checked)}
            labelledBy={titleId}
          >
            {active.options.map((option, position) => (
              // The label is the value: the harness has no option ids, and
              // the answer it matches is the label string itself.
              // `min-h-0` drops the component's 44px touch target: this is a
              // desktop app, and an 11-unit floor on a one-word option is most
              // of the row's height doing nothing.
              <QuestionnaireChoice
                key={option.label}
                value={option.label}
                // Numbers rather than letters: an option's label is a word, so a
                // letter badge reads as that word's initial when it isn't.
                shortcut={position < 9 ? String(position + 1) : undefined}
                invalid={invalid}
                disabled={sent}
                className="min-h-0 py-2"
              >
                <span className="font-medium">{option.label}</span>
                {option.description && (
                  <QuestionnaireChoiceDescription>
                    {option.description}
                  </QuestionnaireChoiceDescription>
                )}
                {option.preview && (
                  <pre className="mt-1.5 overflow-x-auto rounded-md border border-border px-2.5 py-2 font-mono text-xs">
                    {option.preview}
                  </pre>
                )}
              </QuestionnaireChoice>
            ))}

            {active.freeText && !composerId && (
              <QuestionnaireInput
                aria-label="Another answer"
                aria-invalid={invalid || undefined}
                placeholder="Type your answer…"
                disabled={sent}
                value={message}
                onChange={event => edit(active, event.target.value)}
              />
            )}
          </QuestionnaireChoices>
        </QuestionnaireItem>

        <div data-slot="questionnaire-actions" className="flex w-full items-center justify-end gap-2">
          {answered && !own && <span role="status" className="mr-auto text-ui text-muted-foreground">Answered</span>}
          {index > 0 && (
            <Button type="button" data-slot="questionnaire-previous" variant="outline" size="sm" disabled={sent} className="mr-auto"
              onClick={() => update({ ...draft, item: questions[index - 1].question })}>
              Previous
            </Button>
          )}
          {/* Nothing is required: the harness honours a partial set and only
              reports "did not answer" for an empty one. */}
          <Button type="button" data-slot="questionnaire-skip" variant="outline" size="sm" disabled={sent} onClick={() => {
            const name = active.question;
            advance({
              ...draft,
              picked: { ...draft.picked, [name]: [] },
              text: { ...draft.text, [name]: "" },
            });
          }}>
            Skip
          </Button>
          {last ? (
            <Button key="send" type="submit" data-slot="questionnaire-submit" size="sm" disabled={sent}>
              {composerId && message.trim() ? "Send answer" : "Send"}
            </Button>
          ) : (
            <Button key="next" type="button" data-slot="questionnaire-next" size="sm" disabled={sent} onClick={proceed}>
              Next
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

/// What can answer the question on screen, in drawn order.
function answersIn(item: HTMLElement | null): HTMLElement[] {
  return [...(item?.querySelectorAll<HTMLElement>(
    "[data-slot=questionnaire-choice]:not(:disabled), [data-slot=questionnaire-input]:not(:disabled)",
  ) ?? [])];
}

// The harness expects multiple selections in option order, with skipped questions absent.
function collectAnswers(draft: QuestionDraft, questions: Question[]): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const { question, options, freeText } of questions) {
    const values = options.map(option => option.label).filter(label => draft.picked[question]?.includes(label));
    const text = freeText && draft.text[question]?.trim();
    if (text) values.push(text);
    if (values.length) answers[question] = values.join(", ");
  }
  return answers;
}
