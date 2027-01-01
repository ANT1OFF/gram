import { basename } from "node:path";

const minimum = {
  "ai-helpers.spec.ts": 2,
  "approval-states.spec.ts": 4,
  "folder-access.spec.ts": 2,
  "gateways.spec.ts": 4,
  "subscription-agents.spec.ts": 3,
};

export default class CriticalEvidence {
  onBegin(_config, suite) {
    this.tests = suite.allTests();
  }

  onEnd({ status }) {
    if (status !== "passed") return;
    const edits = process.env.GRAM_EDITED_SPECS;
    for (const name of edits ? edits.split("|") : []) {
      if (!this.tests.some((test) => basename(test.location.file) === name + ".spec.ts")) {
        console.error(`Missing edited browser spec ${name}`);
        return { status: "failed" };
      }
    }
    for (const [file, count] of Object.entries(minimum)) {
      const tests = this.tests.filter((test) => basename(test.location.file) === file);
      if (
        tests.length < count ||
        tests.some(
          (test) =>
            test.expectedStatus !== "passed" ||
            test.results.length !== 1 ||
            test.results[0].status !== "passed",
        )
      ) {
        console.error(`Missing or incomplete critical browser evidence for ${file}`);
        return { status: "failed" };
      }
    }
  }
}
