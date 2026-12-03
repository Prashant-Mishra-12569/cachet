import { describe, expect, it } from 'vitest';
import { AccountAddress, buildBasicAccountSigner } from '@concordium/web-sdk';
import { AGENT_ACCOUNT, setupSealing } from '../api/seal-test-setup';
import { createDemoCaller } from './demo-caller';

const CALLEE = '+919336124858';

/**
 * End to end through the real API routes and seal service (memory database, fake chain):
 * the demo AI caller signs a seal request, gets a real signed seal, and closes it again.
 */
async function demoSetup(credits = 50) {
  const ctx = await setupSealing({}, credits);
  ctx.clock.t = Date.now(); // the SDK stamps requests with the real clock
  const agent = await ctx.agentRepo.findByBadge('JyP9Badge42');
  const demo = createDemoCaller({
    apiBase: 'http://cachet.test',
    account: AccountAddress.fromBase58(AGENT_ACCOUNT),
    accountBase58: AGENT_ACCOUNT,
    signer: buildBasicAccountSigner('a'.repeat(64)),
    findAgent: async () => agent,
    companyName: async () => 'Northwind Energy BV',
    network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
    token: 'EUDemo',
    decimals: 6,
    callSeconds: 60,
    fetch: async (input, init) => ctx.app.request(input instanceof Request ? input : String(input), init),
  });
  return { ctx, demo };
}

describe('demo AI caller ("Try it live")', () => {
  it('gets a real seal for the person, with the AI first line and the code', async () => {
    const { ctx, demo } = await demoSetup();
    const { seal, company } = await demo.call(CALLEE);
    expect(company).toBe('Northwind Energy BV');
    expect(seal.code).toMatch(/^\d{2}-\d{2}$/);
    expect(seal.firstLine).toContain(seal.spokenCode);
    expect(demo.isOpen(seal.sealId)).toBe(true);
    const row = await ctx.sealRepo.get(seal.sealId);
    expect(row?.status).toBe('open');
  });

  it('several people at the same moment: every call gets its own seal', async () => {
    const { ctx, demo } = await demoSetup();
    const calls = await Promise.all(
      ['+919336124858', '+919336124859', '+4915112345678'].map((n) => demo.call(n)),
    );
    const ids = new Set(calls.map((c) => c.seal.sealId));
    expect(ids.size).toBe(3);
    for (const id of ids) expect((await ctx.sealRepo.get(id))?.status).toBe('open');
  });

  it('hanging up closes the seal, once', async () => {
    const { ctx, demo } = await demoSetup();
    const { seal } = await demo.call(CALLEE);
    expect(await demo.hangUp(seal.sealId)).toBe(true);
    expect((await ctx.sealRepo.get(seal.sealId))?.status).toBe('closed');
    expect(demo.isOpen(seal.sealId)).toBe(false);
    expect(await demo.hangUp(seal.sealId)).toBe(false);
  });

  it('refuses plainly when the AI caller is not an active registered agent', async () => {
    const off = createDemoCaller({
      apiBase: 'http://cachet.test',
      account: AccountAddress.fromBase58(AGENT_ACCOUNT),
      accountBase58: AGENT_ACCOUNT,
      signer: buildBasicAccountSigner('a'.repeat(64)),
      findAgent: async () => null,
      companyName: async () => null,
      network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
      token: 'EUDemo',
      decimals: 6,
    });
    await expect(off.call(CALLEE)).rejects.toMatchObject({ code: 'not_ready' });
  });
});
