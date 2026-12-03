import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  AccountAddress,
  buildAccountSigner,
  buildBasicAccountSigner,
  parseWallet,
  signMessage,
  verifyMessageSignature,
  type AccountSigner,
  type ConcordiumGRPCClient,
} from '@concordium/web-sdk';
import type { Network } from '@cachet/shared';

export interface LoadedAccountKey {
  address: AccountAddress.Type;
  signer: AccountSigner;
}

export interface LoadKeyOptions {
  /** Path to a Concordium wallet export file (.export). */
  path: string;
  /** The account address this key must belong to. */
  expectedAddress: string;
  network: Network;
  /** Refuse key files located inside this folder (the repository). */
  forbiddenDir?: string | undefined;
}

/** True if `child` is `parent` itself or somewhere inside it. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Load a wallet export and check that it belongs to the expected account on the expected network.
 * Errors never contain key material.
 */
export async function loadAccountKey(options: LoadKeyOptions): Promise<LoadedAccountKey> {
  if (options.forbiddenDir && isInside(options.forbiddenDir, options.path)) {
    throw new Error(`Key file must live outside the project folder: ${options.path}`);
  }

  let raw: string;
  try {
    raw = await readFile(options.path, 'utf8');
  } catch {
    throw new Error(`Cannot read key file: ${options.path}`);
  }
  return keyFromExport(raw, options.path, options);
}

/**
 * The same, from the export's CONTENT (base64), for hosting where secrets are settings, not files
 * (e.g. Railway). Same checks; errors never contain key material.
 */
export function loadAccountKeyFromBase64(options: {
  base64: string;
  /** Used in error messages only, e.g. "CCD_SPONSOR_KEY_B64". */
  label: string;
  expectedAddress: string;
  network: Network;
}): LoadedAccountKey {
  let raw: string;
  try {
    raw = Buffer.from(options.base64.trim(), 'base64').toString('utf8');
  } catch {
    throw new Error(`${options.label} is not valid base64`);
  }
  return keyFromExport(raw, options.label, options);
}

/**
 * A key as a hosting setting, in whichever form a wallet gives it:
 *  - the private key itself (64 hex characters, what "Export private key → Copy" gives on a phone), or
 *  - a wallet export file's content, raw JSON or base64.
 * A bare private key does not say which account it belongs to, so the caller MUST still prove it
 * on chain (verifyKeyOnChain) before trusting it. Errors never contain key material.
 */
export function loadAccountKeyFromSetting(options: {
  value: string;
  /** Used in error messages only, e.g. "TRY_LIVE_AGENT_KEY". */
  label: string;
  expectedAddress: string;
  network: Network;
}): LoadedAccountKey & { bareKey: boolean } {
  const value = options.value.trim();
  if (/^(0x)?[0-9a-f]{64}$/i.test(value)) {
    let address: AccountAddress.Type;
    try {
      address = AccountAddress.fromBase58(options.expectedAddress.trim());
    } catch {
      throw new Error(`${options.label}: the account address is not valid`);
    }
    return { address, signer: buildBasicAccountSigner(value.replace(/^0x/i, '')), bareKey: true };
  }
  const raw = value.startsWith('{') ? value : Buffer.from(value, 'base64').toString('utf8');
  return { ...keyFromExport(raw, options.label, options), bareKey: false };
}

function keyFromExport(
  raw: string,
  source: string,
  options: { expectedAddress: string; network: Network },
): LoadedAccountKey {
  let wallet: ReturnType<typeof parseWallet>;
  try {
    wallet = parseWallet(raw);
  } catch {
    throw new Error(`Not a valid Concordium wallet export: ${source}`);
  }

  if (wallet.environment !== options.network) {
    throw new Error(`Key file is for "${wallet.environment}", but CCD_NETWORK is "${options.network}"`);
  }

  const expected = AccountAddress.fromBase58(options.expectedAddress.trim());
  const actual = AccountAddress.fromBase58(wallet.value.address);
  if (!AccountAddress.equals(expected, actual)) {
    throw new Error(
      `Key file belongs to ${AccountAddress.toBase58(actual)}, not ${AccountAddress.toBase58(expected)}`,
    );
  }

  return { address: actual, signer: buildAccountSigner(wallet) };
}

/**
 * Prove the key really controls the account on-chain: sign a throwaway message (not a
 * transaction, costs nothing) and verify it against the account's on-chain public keys.
 */
export async function verifyKeyOnChain(
  client: ConcordiumGRPCClient,
  key: LoadedAccountKey,
): Promise<boolean> {
  const message = `cachet key check ${new Date().toISOString()}`;
  const signature = await signMessage(key.address, message, key.signer);
  const accountInfo = await client.getAccountInfo(key.address);
  return verifyMessageSignature(message, signature, accountInfo);
}
