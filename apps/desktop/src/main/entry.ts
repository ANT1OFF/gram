import { spawnSync } from "node:child_process";
import { fstatSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

import { LINUX_HOST_SWITCHES } from "@gram/server/host/launch-args";
import { installBootRedaction } from "./boot-redaction.ts";
import { launchOf } from "./shipped-target.ts";

installBootRedaction(process.stderr);

const shipped = (name: string) => join(app.getAppPath(), "out", "server", name);

const relaunchWithSwitches = (): never => {
  const fourth = (() => {
    try {
      fstatSync(3);
      return 3;
    } catch {
      return "ignore" as const;
    }
  })();
  const missing = LINUX_HOST_SWITCHES.filter((switchName) => !process.argv.includes(switchName));
  const done = spawnSync(process.execPath, [...process.argv.slice(1), ...missing], {
    stdio: ["inherit", "inherit", "inherit", fourth],
  });
  if (done.signal !== null) process.kill(process.pid, done.signal);
  process.exit(done.status ?? 1);
};

const walker = shipped("owned-walker.js");
const launch = launchOf(process.argv, {
  host: shipped("gram-host.js"),
  walker,
  probe: shipped("native-probe.js"),
});
if (launch.run === "refuse") {
  process.stderr.write(`Gram: ${launch.why}.\n`);
  process.exit(1);
} else if (launch.run === "app" && process.argv.includes("--gram-companion-process")) {
  require(join(__dirname, "companion-process.js"));
} else if (launch.run === "app") {
  require(join(__dirname, "index.js"));
} else {
  if (
    process.platform === "linux" &&
    !LINUX_HOST_SWITCHES.every((switchName) => process.argv.includes(switchName))
  )
    relaunchWithSwitches();
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  if (launch.target === walker) app.dock?.hide();
  process.argv = [process.execPath, launch.target, ...process.argv.slice(2)];
  require(launch.target);
}
