import { CachetError, createCachetClient, createPayingFetch, type Seal } from '@cachet/sdk';
import type { AccountAddress, AccountSigner } from '@concordium/web-sdk';
import type { AgentRecord } from '../agents/repo';
import { errText } from '../infra/err-text';

/**
 * "Try it live": a REAL demo AI caller, run by this server, that seals a call to whoever asks in the
 * bot. It goes through exactly the same door as any company's AI caller:
 *   its own Concordium key signs the request → Cachet checks the Agent Registry live → x402 credits
 *   (bought by the AI caller itself, in EUDemo) → signed seal → card in Telegram → anchored on chain.
 * The only thing missing is the phone line: Telegram plays the phone, and the bot shows the AI's
 * first sentence. The seal stays open while the "call" lasts, then closes like a real call.
 */
export interface DemoCallerDeps {
  /** This server's own API, e.g. http://127.0.0.1:8787 (the AI caller talks to Cachet over HTTP). */
  apiBase: string;
  account: AccountAddress.Type;
  accountBase58: string;
  signer: AccountSigner;
  /** The registered AI caller record for this account (badge, calling number, company). */
  findAgent: () => Promise<AgentRecord | null>;
  companyName: (businessId: string) => Promise<string | null>;
  network: `${string}:${string}`;
  token: string;
  decimals: number;
  /** How long a demo call lasts before it hangs up by itself. */
  callSeconds?: number;
  fetch?: typeof fetch;
}

export interface DemoCall {
  seal: Seal;
  company: string;
}

export class DemoCallError extends Error {
  constructor(
    readonly code: 'not_ready' | 'no_test_euros' | 'refused' | 'unreachable',
    detail: string,
  ) {
    super(detail);
    this.name = 'DemoCallError';
  }
}

/**
 * Buy more credits in the background once fewer than this are left (a pack of 100 = 1 EUDemo). Kept
 * well above zero so seals almost never have to pay on the spot while a top-up is on its way.
 */
const TOP_UP_BELOW = 30;
const TOP_UP_PACK = 100;

export function createDemoCaller(deps: DemoCallerDeps) {
  const callMs = (deps.callSeconds ?? 180) * 1000;
  const payingFetch = createPayingFetch({
    network: deps.network,
    account: deps.account,
    signer: deps.signer,
    token: deps.token,
    decimals: deps.decimals,
    // A single seal (0.01) or a pack of 100 (1.00); never more.
    maxPerPayment: '1',
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
  const hangUps = new Map<string, NodeJS.Timeout>();
  let toppingUp = false;
  /**
   * One seal request at a time: a seal may have to pay on the spot (x402), and two payments from the
   * same account at the same moment would race for the same transaction number. Seals are ~0.5 s.
   */
  let queue: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  }

  async function client() {
    const agent = await deps.findAgent();
    if (!agent || agent.status !== 'active' || !agent.badge) {
      throw new DemoCallError('not_ready', 'the demo AI caller is not an active registered agent');
    }
    const from = agent.callingNumbers[0];
    const purpose = agent.purposes[0];
    if (!from || !purpose)
      throw new DemoCallError('not_ready', 'the demo AI caller has no number or purpose');
    const company = (await deps.companyName(agent.businessId)) ?? 'the company';
    const cachet = createCachetClient({
      baseUrl: deps.apiBase,
      badge: agent.badge,
      account: deps.accountBase58,
      signer: deps.signer,
      fetch: payingFetch,
    });
    return { cachet, agent, from, purpose, company };
  }

  /** Keep a pack of prepaid credits so seals stay instant (no on-chain wait during the demo). */
  async function topUp(badge: string) {
    if (toppingUp) return;
    toppingUp = true;
    try {
      const res = await payingFetch(
        `${deps.apiBase}/v1/credits/purchase?credits=${TOP_UP_PACK}&badge=${encodeURIComponent(badge)}`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      );
      if (!res.ok) console.warn(`[try-live] credit top-up failed: HTTP ${res.status}`);
      else console.log(`[try-live] bought ${TOP_UP_PACK} seal credits with x402`);
    } catch (err) {
      console.warn('[try-live] credit top-up failed:', errText(err));
    } finally {
      toppingUp = false;
    }
  }

  /** End a demo call now (the person tapped "Hang up", or the call time is over). */
  async function hangUp(sealId: string, reason: 'completed' | 'cancelled' = 'completed'): Promise<boolean> {
    const timer = hangUps.get(sealId);
    if (!timer) return false; // not ours, or already ended
    clearTimeout(timer);
    hangUps.delete(sealId);
    try {
      const { cachet } = await client();
      await cachet.closeSeal(sealId, reason, { retryForMs: 20_000 });
      return true;
    } catch (err) {
      console.warn('[try-live] could not close a demo seal (it expires by itself):', errText(err));
      return false;
    }
  }

  return {
    /** Seal a demo call to `to` (E.164). The seal closes by itself after the call time. */
    async call(to: string): Promise<DemoCall> {
      const { cachet, agent, from, purpose, company } = await client();
      let seal: Seal;
      try {
        seal = await oneAtATime(() =>
          cachet.sealCall({ to, from, purpose, message: 'Live demo call from Cachet' }),
        );
      } catch (err) {
        if (err instanceof CachetError) {
          throw new DemoCallError(
            err.code === 'payment_required' ? 'no_test_euros' : 'refused',
            `${err.code}: ${err.message}`,
          );
        }
        // x402: the AI caller could not pay (no EUDemo) shows up as a failed payment, not a CachetError.
        const text = errText(err);
        throw new DemoCallError(
          /payment|balance|insufficient/i.test(text) ? 'no_test_euros' : 'unreachable',
          text,
        );
      }
      if (seal.creditsLeft < TOP_UP_BELOW && agent.badge) void topUp(agent.badge);
      const timer = setTimeout(() => void hangUp(seal.sealId, 'completed'), callMs);
      timer.unref();
      hangUps.set(seal.sealId, timer);
      return { seal, company };
    },

    hangUp,

    /** True while this seal is a demo call that has not ended yet. */
    isOpen: (sealId: string) => hangUps.has(sealId),
  };
}

export type DemoCaller = ReturnType<typeof createDemoCaller>;
