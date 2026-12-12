// SHA256SUMS generation and Ed25519 signature writing for verify-release-artifacts.ts assemble, in its own
// module because verify-release-artifacts.ts is at the 1000-line ratchet ceiling (goat/code-budget).
// The release public key ships as a standalone asset covered by SHA256SUMS so a cautious user can verify
// SHA256SUMS.sig without extracting the key from the very tarball the signature protects (issue #5623).
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as rt from "./release-types.ts";
import { SHA256SUMS_MLDSA65_SIG_FILE } from "./mldsa65.ts";

export interface SumsAndSignatureResult {
  readonly sha256SumsPath: string;
  readonly sha256SumsContent: string;
  readonly sha256SumsSigPath?: string;
}

export async function writeSumsAndSignatures(input: {
  readonly dir: string;
  readonly signingPublicKeyPem?: string;
  readonly bundledPublicKeyPem?: string;
  readonly rawPrivateKey?: string;
}): Promise<SumsAndSignatureResult> {
  const { dir } = input;
  const sumsPath = join(dir, "SHA256SUMS");
  const sigPath = join(dir, "SHA256SUMS.sig");

  if (input.signingPublicKeyPem !== undefined) {
    await writeFile(join(dir, "release-public-key.pem"), `${input.signingPublicKeyPem.trimEnd()}\n`, "utf8");
  }

  const sumEntries: Array<{ readonly name: string; readonly sha256: string }> = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "SHA256SUMS" || entry.name === "SHA256SUMS.sig" || entry.name === SHA256SUMS_MLDSA65_SIG_FILE) continue;
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Release directory contains non-regular file entry: ${entry.name}`);
    sumEntries.push({ name: entry.name, sha256: (await rt.hashFile(join(dir, entry.name))).sha256 });
  }
  const sha256SumsContent = rt.formatSha256Sums(sumEntries);
  await writeFile(sumsPath, sha256SumsContent, "utf8");
  const readBack = await readFile(sumsPath, "utf8");
  if (readBack !== sha256SumsContent || rt.parseSha256Sums(readBack).length !== sumEntries.length) {
    throw new Error("SHA256SUMS read-back verification failed.");
  }

  if (input.rawPrivateKey !== undefined && input.signingPublicKeyPem !== undefined) {
    const sumsBytes = Buffer.from(sha256SumsContent, "utf8");
    const sigBase64 = rt.signEd25519Base64(sumsBytes, input.rawPrivateKey);
    await writeFile(sigPath, `${sigBase64}\n`, "utf8");
    const sigReadBack = (await readFile(sigPath, "utf8")).trim();
    if (!rt.verifyEd25519Base64(sumsBytes, sigReadBack, input.signingPublicKeyPem)) {
      throw new Error("Ed25519 signature self-verification failed for SHA256SUMS.sig.");
    }
    if (input.bundledPublicKeyPem !== undefined && !rt.verifyEd25519Base64(sumsBytes, sigReadBack, input.bundledPublicKeyPem)) {
      throw new Error("Ed25519 signature verification against bundled public key failed for SHA256SUMS.sig.");
    }
    return { sha256SumsPath: sumsPath, sha256SumsContent: readBack, sha256SumsSigPath: sigPath };
  }
  await rm(sigPath, { force: true });
  return { sha256SumsPath: sumsPath, sha256SumsContent: readBack };
}
