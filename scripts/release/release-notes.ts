// Release notes rendering for publish-release.ts, in its own module because publish-release.ts is at the
// 1000-line ratchet ceiling (goat/code-budget). The verification commands must stay copy-pastable exactly as
// written: the release Ed25519 signature is raw Ed25519, which openssl only verifies with -rawin (issue #5623).
import type { LocalReleaseAsset, ReleaseChannel } from "./publish-release.ts";

export function normalizeHighlights(
  raw: string | readonly string[] | undefined,
): readonly string[] {
  if (raw === undefined) return [];
  const items = typeof raw === "string" ? raw.split(/\r?\n/) : raw;
  return items
    .map((line) => line.trim().replace(/^[-*]\s+/, "").trim())
    .filter((line) => line.length > 0);
}

export function renderReleaseNotes(input: {
  readonly name: string;
  readonly version: string;
  readonly channel: ReleaseChannel;
  readonly sha: string;
  readonly tag: string;
  readonly assets: readonly LocalReleaseAsset[];
  readonly highlights?: string | readonly string[];
}): string {
  const shortSha = input.sha.slice(0, 12);
  const lines: string[] = [
    `# ${input.name}`,
    "",
    `- **Channel**: \`${input.channel}\``,
    `- **Version**: \`${input.version}\``,
    `- **Tag**: \`${input.tag}\``,
    `- **Commit**: \`${input.sha}\` (\`${shortSha}\`)`,
  ];
  const highlights = normalizeHighlights(input.highlights);
  if (highlights.length > 0) {
    lines.push("", "### Highlights", "");
    for (const item of highlights) lines.push(`- ${item}`);
  }
  lines.push("", "## Assets", "");
  for (const asset of input.assets) lines.push(`- \`${asset.name}\` (${asset.size} bytes)`);
  lines.push(
    "",
    "## Checksum Verification",
    "",
    "```bash",
    "shasum -a 256 -c SHA256SUMS --ignore-missing",
    "# or on Linux:",
    "sha256sum -c SHA256SUMS --ignore-missing",
    "```",
    "",
    "## Signature Verification",
    "",
    "`SHA256SUMS` is signed with the release Ed25519 key, published beside it as the `release-public-key.pem`",
    "asset. The signature is raw Ed25519, so `openssl` needs the `-rawin` flag:",
    "Cross-check the key against the copy committed in the source repository (`apps/desktop/resources/release-public-key.pem`)",
    "",
    "```bash",
    "openssl base64 -d -in SHA256SUMS.sig -out sums.sig.bin",
    "openssl pkeyutl -verify -pubin -inkey release-public-key.pem -sigfile sums.sig.bin -rawin -in SHA256SUMS",
    "# expected output: Signature Verified Successfully",
    "```",
    "",
  );
  return lines.join("\n");
}
