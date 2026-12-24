import { questions } from "@/hooks/useQuestionComposer";
import { dictationSuffix } from "@/hooks/useDraft";

type CardTarget = {
  secret: boolean;
  insert: (text: string) => boolean;
};

/// Capture the destination before the microphone opens, but read its text at delivery.
export function cardDictation(session: string | null): CardTarget | undefined {
  const focused = document.activeElement;
  const field = focused?.matches("[data-dictation-field]")
    ? focused
    : focused?.closest(".question-request")?.querySelector("[data-slot=questionnaire-item][data-active] textarea");
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    return fieldTarget(field);
  }

  if (!session) return;
  const key = questions.answerFor(session)?.key;
  if (!key) return;
  return {
    secret: false,
    insert(text) {
      const answer = questions.answerFor(session);
      if (answer?.key !== key) return false;
      answer.setMessage(answer.message + dictationSuffix(answer.message, text));
      document.getElementById("answer-" + session)?.querySelector<HTMLElement>('[role="textbox"]')?.focus();
      return true;
    },
  };
}

function fieldTarget(element: HTMLInputElement | HTMLTextAreaElement): CardTarget {
  const ref = new WeakRef(element);
  const secret = element.dataset.dictationField === "secret";
  return {
    secret,
    insert(text) {
      const field = ref.deref();
      if (!field?.isConnected || field.disabled || field.readOnly || field.closest("[inert]")) return false;
      if (field.closest("[data-slot=questionnaire-item]:not([data-active])")) return false;
      const end = field.value.length;
      const suffix = secret ? text.trim() : dictationSuffix(field.value, text);
      if (field.maxLength >= 0 && end + suffix.length > field.maxLength) return false;
      if (secret) {
        field.setRangeText(suffix, end, end, "end");
      } else {
        // React tracks direct assignments and would swallow the following input event.
        const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, field.value + suffix);
      }
      field.dispatchEvent(new Event("input", { bubbles: true }));
      if (document.activeElement === document.body) field.focus();
      return true;
    },
  };
}
