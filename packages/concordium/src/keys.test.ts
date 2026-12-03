import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAccountKey, loadAccountKeyFromBase64, loadAccountKeyFromSetting } from './keys';

// A real-format testnet address (public, from the Agent Registry listing). No keys involved.
const ADDRESS = '3dt3UMPzRASZndjmKpSWgCP2HhmoxZrgs8FDPtZjNHZzj13hhB';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cachet-keys-test-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadAccountKey safety checks', () => {
  it('refuses key files inside the project folder', async () => {
    const path = join(dir, 'inside.export');
    await writeFile(path, '{}');
    await expect(
      loadAccountKey({ path, expectedAddress: ADDRESS, network: 'testnet', forbiddenDir: dir }),
    ).rejects.toThrow('outside the project folder');
  });

  it('gives a plain error for a missing file', async () => {
    await expect(
      loadAccountKey({ path: join(dir, 'missing.export'), expectedAddress: ADDRESS, network: 'testnet' }),
    ).rejects.toThrow('Cannot read key file');
  });

  it('rejects a file that is not a wallet export, without echoing its content', async () => {
    const path = join(dir, 'garbage.export');
    await writeFile(path, 'super-secret-not-json');
    const result = loadAccountKey({ path, expectedAddress: ADDRESS, network: 'testnet' });
    await expect(result).rejects.toThrow('Not a valid Concordium wallet export');
    await expect(result).rejects.not.toThrow('super-secret');
  });
});

describe('loadAccountKeyFromBase64 (hosting secrets)', () => {
  it('rejects content that is not a wallet export, naming only the setting, never the content', () => {
    const base64 = Buffer.from('super-secret-not-json').toString('base64');
    const load = () =>
      loadAccountKeyFromBase64({
        base64,
        label: 'CCD_SPONSOR_KEY_B64',
        expectedAddress: ADDRESS,
        network: 'testnet',
      });
    expect(load).toThrow('Not a valid Concordium wallet export: CCD_SPONSOR_KEY_B64');
    expect(load).not.toThrow('super-secret');
  });
});

describe('loadAccountKeyFromSetting (a key pasted from a wallet)', () => {
  // A throwaway Ed25519 private key made up for this test: it controls nothing.
  const HEX = 'a'.repeat(64);

  it('accepts a bare 64-hex private key and signs with it', async () => {
    const key = loadAccountKeyFromSetting({
      value: `  ${HEX}\n`,
      label: 'TRY_LIVE_AGENT_KEY',
      expectedAddress: ADDRESS,
      network: 'testnet',
    });
    expect(key.bareKey).toBe(true);
    const signature = await key.signer.sign(new Uint8Array([1, 2, 3]).buffer);
    expect(signature['0']?.['0']).toMatch(/^[0-9a-f]{128}$/);
  });

  it('also takes "0x"-prefixed keys', () => {
    const key = loadAccountKeyFromSetting({
      value: `0x${HEX}`,
      label: 'TRY_LIVE_AGENT_KEY',
      expectedAddress: ADDRESS,
      network: 'testnet',
    });
    expect(key.bareKey).toBe(true);
  });

  it('treats anything else as a wallet export and never echoes it', () => {
    const load = () =>
      loadAccountKeyFromSetting({
        value: 'super-secret-not-a-key',
        label: 'TRY_LIVE_AGENT_KEY',
        expectedAddress: ADDRESS,
        network: 'testnet',
      });
    expect(load).toThrow('Not a valid Concordium wallet export: TRY_LIVE_AGENT_KEY');
    expect(load).not.toThrow('super-secret');
  });

  it('rejects a broken account address without echoing the key', () => {
    const load = () =>
      loadAccountKeyFromSetting({
        value: HEX,
        label: 'TRY_LIVE_AGENT_KEY',
        expectedAddress: 'not-an-address',
        network: 'testnet',
      });
    expect(load).toThrow('the account address is not valid');
    expect(load).not.toThrow(HEX);
  });
});
