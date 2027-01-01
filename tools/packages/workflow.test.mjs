// The packages workflow's publishing rules, read from the file itself so an edit can't drop one
// quietly: only main and releases publish, the switch stops both, and the token that
// writes packages never meets an install.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (file) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const text = read(".github/workflows/packages.yml");

/** A job's lines, from its key to the next job's. */
const job = (name) => {
  const start = text.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(0);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
};

describe("packages.yml", () => {
  it("publishes only from main or a published release, and not with the switch off", () => {
    expect(text).toContain(
      "PUBLISHING: ${{ vars.GRAM_PUBLISH_PACKAGES != 'false' && (github.event_name == 'release' || (github.event_name == 'push' && github.ref == 'refs/heads/main')) }}",
    );
    expect(text).toMatch(/\n {2}push:\n {4}# [^\n]+\n {4}branches: \[main\]\n/);
    expect(text).toMatch(/\n {2}release:\n {4}types: \[published\]\n/);
    for (const name of ["publish", "manifest"]) {
      expect(job(name)).toMatch(/\n {4}if: needs\.pack\.outputs\.publishing == 'true'\n/);
    }
    expect(job("image")).toMatch(
      /- name: Push\n {8}if: needs\.pack\.outputs\.publishing == 'true'\n/,
    );
    // Every upload sits behind one of those conditions.
    expect(
      text.match(/docker push|imagetools create|publish\.mjs --registry "\$REGISTRY"/g),
    ).toEqual([
      'publish.mjs --registry "$REGISTRY"',
      'publish.mjs --registry "$REGISTRY"',
      'publish.mjs --registry "$REGISTRY"',
      "docker push",
      "imagetools create",
    ]);
    expect(job("pack")).toContain('publish.mjs --registry "$REGISTRY" --dry-run');
  });

  it("builds and smoke checks both native pairs before a registry login", () => {
    const image = job("image");
    expect(image).toContain("runs-on: ${{ matrix.runner }}");
    expect(image).toContain("arch: [amd64, arm64]");
    expect(image).toMatch(/arch: amd64\s+runner: ubuntu-24\.04\n/);
    expect(image).toMatch(/arch: arm64\s+runner: ubuntu-24\.04-arm\n/);
    expect(image).not.toMatch(/matrix\.target|--cache-from|--cache-to|actions\/cache@/);
    const [build, push] = image.split("- name: Push");
    expect(build).not.toMatch(/github\.token|docker login/);
    expect(build).toContain('docker build -f docker/Dockerfile --target "$1"');
    expect(build).toContain("ghcr.io/${OWNER,,}/$2:$VERSION-$ARCH");
    expect(build).toContain("build control-plane gram");
    expect(build).toContain("build host gram-host");
    expect(build).toContain(
      'docker run --rm "ghcr.io/${OWNER,,}/gram-host:$VERSION-$ARCH" gram-host status | grep -F "Not joined"',
    );
    expect(push).not.toMatch(/docker (build|run)/);
    expect(push).toContain("TOKEN: ${{ github.token }}");
  });

  it("keeps both retry budgets and joins only after both native workers succeed", () => {
    const image = job("image");
    expect(image).toContain("for attempt in 1 2 3");
    expect(image).toContain('docker push "ghcr.io/${OWNER,,}/$1:$VERSION-$ARCH"');
    expect(image).toContain("push_image gram || failed=1");
    expect(image).toContain("push_image gram-host || failed=1");
    expect(image).toMatch(/docker logout ghcr\.io\s+exit "\$failed"/);
    const manifest = job("manifest");
    expect(manifest).toContain("needs: [pack, image]");
    expect(manifest).toContain("image: [gram, gram-host]");
    expect(manifest).toContain('"$name:$VERSION-amd64" "$name:$VERSION-arm64"');
  });

  it("grants nothing at the top and no write to the job that installs", () => {
    expect(text).toMatch(/\npermissions: \{\}\n/);
    expect(job("pack")).toMatch(/permissions:\n {6}contents: read\n {4}outputs:/);
    expect(job("pack")).toContain("bun install --frozen-lockfile");
  });

  it("writes packages from a job that installs nothing", () => {
    const publish = job("publish");
    expect(publish).toMatch(/packages: write/);
    expect(publish).not.toMatch(/bun |npm install|npm ci|setup-bun/);
    expect(publish).not.toMatch(/uses: actions\/cache@/);
  });

  it("pins every action to a commit and never keeps the checkout's token", () => {
    const uses = [...text.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    const checkouts = text.split("uses: actions/checkout@").slice(1);
    for (const checkout of checkouts)
      expect(checkout).toMatch(/^\S+ # \S+\n\s+with:\n\s+persist-credentials: false/);
  });

  it("splices no event value into a script", () => {
    const scripts = [...text.matchAll(/run: \|\n((?: {10}.*\n|\n)+)/g)].map((match) => match[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(script).not.toContain("${{");
  });
});

it("installs every workspace and its native postinstall before copying changing sources", () => {
  const { workspaces } = JSON.parse(read("package.json"));
  const [inputs, build] = read("docker/Dockerfile").split("RUN bun install --frozen-lockfile");
  expect(build).toContain("COPY . .");
  const copies = [...inputs.matchAll(/^COPY (?:--parents )?(.+) \S+$/gm)].flatMap(([, paths]) =>
    paths.split(" "),
  );
  expect(copies.toSorted()).toEqual(
    [
      "package.json",
      "bun.lock",
      "bunfig.toml",
      ".npmrc",
      "patches",
      "tools/sherpa-onnx",
      ...workspaces.packages.map((path) => path + "/package.json"),
    ].toSorted(),
  );
  expect(inputs).toContain("COPY --parents ");
});
