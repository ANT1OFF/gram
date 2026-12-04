import { useId, type KeyboardEvent } from "react";

import { RecommendedTag } from "@/components/recommended-tag";
import { Kbd } from "@/orchestration/ask-choices";

import { chooseOther, toggleOption, typeOther, type Choice } from "./choice-model";

/**
 * A question's choices, as radios or, when several may be picked, checkboxes, with "Other…" last
 * for an answer in the user's own words. On a single-select question Other is one of the radios,
 * so an answer is an option or the typed text, never both. The thread's question card and an
 * orchestrator's open questions answer through it; `recommended` names the choice the agent would
 * make, said in a tag and never picked for the user. With `hints`, each shows the number key that
 * picks it (`answerKey`).
 */
export function ChoiceList({
  question,
  options,
  multiSelect,
  recommended,
  value,
  onChange,
  hints = false,
}: {
  question: string;
  options: readonly { readonly label: string; readonly description?: string | undefined }[];
  multiSelect: boolean;
  recommended?: string | undefined;
  value: Choice;
  onChange: (choice: Choice) => void;
  hints?: boolean;
}) {
  const hint = (index: number) =>
    hints && index < 9 ? (
      <Kbd hidden className="mt-0.5 ml-auto shrink-0">
        {index + 1}
      </Kbd>
    ) : null;
  const name = useId();
  const optionId = (index: number) => `${name}-${index}`;
  const fieldId = `${name}-other`;
  const pick = (label: string) => onChange(toggleOption(value, label, multiSelect));
  const stepOut = (event: KeyboardEvent<HTMLInputElement>) => {
    if (multiSelect || options.length === 0) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const index = event.key === "ArrowUp" ? options.length - 1 : 0;
    pick(options[index]!.label);
    document.getElementById(optionId(index))?.focus();
  };
  return (
    <>
      {options.map((option, index) => (
        <div
          key={option.label}
          className="flex items-start gap-2 rounded-(--radius-sm) px-1 py-0.5 hover:bg-muted/50"
        >
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
            <input
              id={optionId(index)}
              type={multiSelect ? "checkbox" : "radio"}
              name={name}
              className="mt-1 accent-(--accent)"
              data-choice-index={index}
              checked={value.selected.includes(option.label)}
              onChange={() => pick(option.label)}
            />
            <span className="min-w-0 flex-1">
              {option.label}
              {option.label === recommended && (
                <RecommendedTag testId="choice-recommended" className="ml-1.5" />
              )}
              {option.description !== undefined && (
                <span className="block text-meta text-muted-foreground">{option.description}</span>
              )}
            </span>
          </label>
          {hint(index)}
        </div>
      ))}
      <div className="flex items-center gap-2 px-1 py-0.5">
        <input
          type={multiSelect ? "checkbox" : "radio"}
          name={name}
          aria-label="Other"
          className="accent-(--accent)"
          data-choice-index={options.length}
          checked={value.otherChosen}
          onChange={(event) => {
            onChange(chooseOther(value, event.target.checked, multiSelect));
            if (event.target.checked) document.getElementById(fieldId)?.focus();
          }}
        />
        <input
          id={fieldId}
          type="text"
          aria-label={`Other answer: ${question}`}
          placeholder="Other…"
          className="min-w-0 flex-1 rounded-(--radius-sm) border border-input bg-transparent px-2 py-1 text-reading outline-none focus-visible:ring-2 focus-visible:ring-ring"
          value={value.other}
          onFocus={() => {
            if (!multiSelect && !value.otherChosen) onChange(chooseOther(value, true, false));
          }}
          onChange={(event) => onChange(typeOther(value, event.target.value, multiSelect))}
          onKeyDown={stepOut}
        />
        {hint(options.length)}
      </div>
    </>
  );
}
