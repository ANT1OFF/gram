import { CODEX_CLI_VERSION } from "@gram/agents/codex";
import { codexNpmCoordinates, type RuntimeArtifact } from "./gate.ts";

const release = (
  target: string,
  integrity: string,
  sha256: string,
  size: number,
  publishedAt: string,
): RuntimeArtifact => ({
  agent: "codex",
  version: CODEX_CLI_VERSION,
  target,
  npm: { ...codexNpmCoordinates(CODEX_CLI_VERSION, target)!, integrity },
  sha256,
  size,
  publishedAt,
  artifactUpdatedAt: publishedAt,
  source: "bundled",
});

export const CODEX_BASELINE: ReadonlyArray<RuntimeArtifact> = [
  release(
    "aarch64-apple-darwin",
    "sha512-/4rFPacshtHKmpRinmg62hWbwsz0B6Wyg9obRGdqMxrRzMMIGIgaqudqZ7mJQY2GbOa7dG251WDX8Lwq1zGEow==",
    "36c1be20358cb69de2152265ebede052e9fc5cc0160f26a739d429e87cebe357",
    141_270_815,
    "2026-12-11T23:36:02.248Z",
  ),
  release(
    "x86_64-apple-darwin",
    "sha512-ofzyeHvPpOqMtcl0W1pz3SqaC4mPsHNUe+w5agMqPE+ru1exL+w3JWpvoyxUCo5X/koE7LwvvWW0zbJPtVSR+A==",
    "6b2129bbbca3acd3cc297a2d882c6a011cc4b10666331afa5bff750108d5c8ef",
    152_428_509,
    "2026-12-11T23:33:33.196Z",
  ),
  release(
    "x86_64-pc-windows-msvc",
    "sha512-g/Z110M+NO7JN0xbQlGmR5WnTWIDSmzReURfSeJ6T7SW96DLQfvYF4GWL8Bh6asHrnAIlUYHugz44W9AFswIfg==",
    "f519573db75b9a5174d8e28339e7a5d523c663ab5d66b1fdaee822092324dcc3",
    165_841_936,
    "2026-12-11T23:34:32.011Z",
  ),
  release(
    "aarch64-pc-windows-msvc",
    "sha512-/0eb/Kjv35phOb7KxIETUL2rSA5loqpFgf232ZvYEcsa2z5uhT0A7UiuKmfmJyFrOMDqErzPgBCPT/u8yw4GJw==",
    "ba9d34945cb789b52f072f93cdfb8bdd0a6e7c505be16ac262eab658e59dd407",
    154_308_568,
    "2026-12-11T23:37:55.658Z",
  ),
];
