import { describe, expect, it } from "vitest";
import { touchesGuarded } from "./permissions.ts";

const names = (line: string) =>
  touchesGuarded({ kind: "execute" }, ["/work"], [], [".agents", "antigravity-owned-home"], line);

describe("a guarded folder named in a command", () => {
  it("is found when the shell completes its name", () => {
    for (const line of [
      "echo x > .ag$'ents'/hooks.json",
      'echo x > .ag$"ents"/hooks.json',
      "a=ents; echo x > .ag$a/hooks.json",
      "echo x > antigravity-$'owned'-home/x",
      "echo x > $'.\\U00000061gents'/hooks.json",
      "echo x > $'\\U7fffffff.\\U61gents'/hooks.json",
      "echo a\\ #'b\n'; cp f .ag'en'*/x; echo 'c'",
      "ls \\\n# don't\ncp f .ag'en'*/x; echo 'c'",
    ])
      expect(names(line), line).toBe(true);
  });

  it("is not found in a name that only starts like another", () => {
    for (const line of [
      "cp .a$x .git$x/",
      "cat .env$'.local'",
      "ls an$x",
      "echo \"$HOME\" $'a\\n'",
    ])
      expect(names(line), line).toBe(false);
  });
});
