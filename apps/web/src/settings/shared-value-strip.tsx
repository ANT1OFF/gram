import {
  sharedValueError,
  type SharedMcpServer,
  type SharedMcpServerEntry,
  type SharedMcpServerState,
} from "@gram/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { valueNamesOf, withValueName } from "./shared-credentials-model";
import { checkAddition, SHARED_KEY } from "./shared-servers-model";

const PLAIN_HEADER = /^[\x20-\x7e]*$/;

/**
 * Adds or replaces one value a confirmed server takes: a header's key for a remote server, a
 * variable for a program. With no `name`, the person names a new one, which the row's definition
 * gains before its value is kept. The value goes once to Gram's key store and is never shown again.
 */
export function SharedValueStrip({
  entry,
  name,
  onSave,
  onDone,
}: {
  entry: SharedMcpServerEntry;
  name: string | undefined;
  onSave: (next: SharedMcpServer) => Promise<SharedMcpServerState>;
  onDone: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const server = entry.server;
  const remote = server.server.type === "http";
  const [newName, setNewName] = useState("");
  const [value, setValue] = useState("");
  const nameId = useId();
  const noteId = useId();
  const named = name ?? newName.trim();
  const replacing =
    name !== undefined &&
    (entry.values ?? []).some((each) => each.set && each.name.toLowerCase() === name.toLowerCase());
  const nameError =
    name !== undefined || named === ""
      ? undefined
      : valueNamesOf(server).some((each) => each.toLowerCase() === named.toLowerCase())
        ? `${server.name} already takes ${named}.`
        : (() => {
            const checked = checkAddition(withValueName(server, named), []);
            return "error" in checked ? checked.error : undefined;
          })();
  const valueError =
    value === ""
      ? undefined
      : (sharedValueError(value) ??
        (remote && !PLAIN_HEADER.test(value)
          ? "A key that goes in a header can only use plain ASCII letters, digits and punctuation."
          : undefined));
  const keep = useMutation({
    mutationFn: async () => {
      if (name !== undefined) return api.setSharedValue(server, name, value);
      const saved = await onSave(withValueName(server, named));
      const shown = saved.entries.find((each) => each.server.name === server.name)?.server;
      if (shown === undefined) throw new Error(`${server.name} is no longer in the list.`);
      return api.setSharedValue(shown, named, value);
    },
    onSuccess: (state) => {
      queryClient.setQueryData(SHARED_KEY, state);
      setValue("");
      onDone();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (named === "" || value === "" || nameError !== undefined || valueError !== undefined) return;
    keep.mutate();
  };
  const title =
    name === undefined
      ? remote
        ? `Add a key to ${server.name}`
        : `Add a value to ${server.name}`
      : `${replacing ? "Replace" : "Set"} ${name} for ${server.name}`;
  return (
    <form
      aria-label={title}
      data-testid="shared-value-strip"
      className="flex flex-col gap-2 rounded-md border border-border p-2 text-meta"
      onSubmit={submit}
    >
      <p className="text-muted-foreground">
        {name === undefined
          ? remote
            ? "Name the header the server reads its key from, then enter the key. Gram's proxy adds it to every request, so no agent holds it."
            : "Name the variable the program reads, then enter its value. Gram gives it to this program alone."
          : remote
            ? `Enter the value of ${name}, as the server's documentation gives it${name.toLowerCase() === "authorization" ? ", such as Bearer and the token" : ""}.`
            : `Enter the value of ${name}.`}
      </p>
      <div className="flex flex-wrap items-start gap-2">
        {name === undefined && (
          <div className="flex min-w-0 flex-col gap-1">
            <Input
              aria-label={remote ? "Header name" : "Variable name"}
              placeholder={remote ? "X-Api-Key or Authorization" : "API_KEY"}
              className="w-56 font-mono text-meta"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={newName}
              invalid={nameError !== undefined}
              {...(nameError === undefined ? {} : { "aria-describedby": nameId })}
              onChange={(event) => {
                setNewName(event.target.value);
                keep.reset();
              }}
            />
            {nameError !== undefined && (
              <span id={nameId} role="alert" className="text-destructive">
                {nameError}
              </span>
            )}
          </div>
        )}
        <Input
          type="password"
          aria-label={`Value of ${named === "" ? "the new key" : named}`}
          aria-describedby={noteId}
          placeholder={replacing ? "New value" : "Value"}
          className="w-64 max-w-full font-mono text-meta"
          autoComplete="off"
          spellCheck={false}
          autoFocus={name !== undefined}
          value={value}
          invalid={valueError !== undefined}
          onChange={(event) => {
            setValue(event.target.value);
            keep.reset();
          }}
        />
      </div>
      <p id={noteId} className="text-muted-foreground">
        Gram keeps it in its key store and never shows it again. A value under 8 characters, a
        number, true or false is taken out of agents&rsquo; messages and errors only where it
        follows its name (<span className="font-mono">{named === "" ? "NAME" : named}=</span> or{" "}
        <span className="font-mono">{named === "" ? "NAME" : named}:</span>).
      </p>
      {(valueError ?? (keep.error === null ? undefined : errorMessage(keep.error))) !==
        undefined && (
        <p role="alert" className="text-destructive">
          {valueError ?? errorMessage(keep.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            named === "" || value === "" || nameError !== undefined || valueError !== undefined
          }
          pending={keep.isPending}
          pendingLabel="Keeping…"
        >
          {replacing ? "Replace" : "Keep"}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={keep.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
