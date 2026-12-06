import * as fs from "node:fs";
import { Socket } from "node:net";

import { type ResetPlan, walkOwnedHome } from "./owned-walk.ts";

const PLAN_AND_ANSWER_FD = 3;

const answerTo = (planLine: string): string => {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plan is Gram's own, written by `resetOwnedHome`
    walkOwnedHome(fs, process, JSON.parse(planLine) as ResetPlan);
    return JSON.stringify({ ok: true });
  } catch (error) {
    return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
  }
};

const channel = new Socket({ fd: PLAN_AND_ANSWER_FD, readable: true, writable: true });
const answerThenEnd = (planLine: string) =>
  channel.write(`${answerTo(planLine)}\n`, () => process.exit(0));

let input = "";
let walked = false;
channel.setEncoding("utf8");
channel.on("error", () => process.exit(1));
channel.on("end", () => {
  if (!walked) process.exit(1);
});
channel.on("data", (chunk: string) => {
  if (walked) return;
  input += chunk;
  const end = input.indexOf("\n");
  if (end === -1) return;
  walked = true;
  answerThenEnd(input.slice(0, end));
});
