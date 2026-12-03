import { errText } from './infra/err-text';
import { createSponsorWatch } from './worker/sponsor-watch';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { TokenId } from '@concordium/web-sdk/plt';
import {
  accountOfCredential,
  buildSponsoredTransfer,
  createGrpcClient,
  finalizedSummary,
  findTokenTransfers,
  tokenBalanceRaw,
  transferMatches,
  createCachedMessageVerifier,
  createRegistryClient,
  createTxSender,
  parseContractAddress,
  loadAccountKey,
  loadAccountKeyFromBase64,
  loadAccountKeyFromSetting,
  verifyAccountMessage,
  verifyKeyOnChain,
  getAccountSnapshot,
  transferCheck,
} from '@cachet/concordium';
import { loadSealSigningKey } from '@cachet/shared/seal';
import { createDb, runMigrations } from '@cachet/db';
import pkg from '../package.json' with { type: 'json' };
import { createGistCardHost } from './agents/card-host';
import { createRegistryGateway } from './agents/registry-gateway';
import { createAgentRepo } from './agents/repo';
import { createAgentService } from './agents/service';
import { createApp } from './api/app';
import { createAuthService } from './auth/service';
import { createBot, startBotPolling } from './bot/bot';
import { createConsentsRepo } from './bot/consents-repo';
import { createSealDelivery } from './bot/delivery';
import { createFamilyRepo } from './bot/family-repo';
import { createPeopleRepo } from './bot/people-repo';
import { createPhoneCipher } from './bot/phone-crypto';
import { createReportsRepo } from './bot/reports-repo';
import { createCompanyProofService } from './business/company-proof';
import { createBusinessRepo } from './business/repo';
import { loadEnv } from './env';
import { webAppSecret } from './miniapp/init-data';
import { createHostedFacilitator, createLocalFacilitator } from './facilitator/index';
import { createSealBilling } from './x402/billing';
import type { FacilitatorClient } from '@x402/core/server';
import { NETWORK_CONFIG } from '@cachet/shared';
import { createRedisKv } from './infra/kv';
import { createSealRepo } from './seals/repo';
import { createCredentialChecker, createCredentialIssuer } from './agents/credentials';
import { createPublicStats, createStatsSource } from './stats/public-stats';
import { createDashboard, createDashboardSource } from './business/dashboard';
import { createCompanyDirectory } from './business/companies';
import { createRiskEngine, createRiskSource } from './business/risk';
import { createApiKeyRepo, createApiKeys } from './business/api-keys';
import { createSealService } from './seals/service';
import { createVerifierClient } from './verify/verifier-client';
import { createAnchorRepo } from './worker/anchor-repo';
import { createAnchorWorker } from './worker/anchoring';
import { createPaymentsRepo } from './pay/repo';
import { createPayService } from './pay/service';
import { createDemoCaller, type DemoCaller } from './try-live/demo-caller';

let env;
try {
  env = loadEnv();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

const kv = await createRedisKv(env.REDIS_URL).catch((err: unknown) => {
  console.error(
    `[redis] cannot connect to ${env.REDIS_URL}. Is Docker running? Try "pnpm db:up".`,
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});

const database = createDb(env.DATABASE_URL);
try {
  await runMigrations(database);
  console.log('[db] connected, migrations up to date');
} catch (err) {
  console.error('[db] cannot connect or migrate. Is Docker running? Try "pnpm db:up".', err);
  process.exit(1);
}

const grpc = createGrpcClient({ network: env.CCD_NETWORK, host: env.CCD_GRPC_HOST, port: env.CCD_GRPC_PORT });
const verifier = createVerifierClient({ url: env.VERIFIER_URL, healthUrl: env.VERIFIER_HEALTH_URL });
const repo = createBusinessRepo(database.db);

const auth = createAuthService({
  kv,
  network: env.CCD_NETWORK,
  webOrigin: env.WEB_ORIGIN,
  verifyMessage: (address, message, signature) => verifyAccountMessage(grpc, address, message, signature),
});

const companyProof = createCompanyProofService({
  kv,
  verifier,
  repo,
  network: env.CCD_NETWORK,
  companyIssuers: env.COMPANY_ID_ISSUERS,
  accountOfCredential: (credId) => accountOfCredential(grpc, credId),
});

const registry = createRegistryClient({ baseUrl: env.AGENT_REGISTRY_API });
const cardHost = env.GIST_TOKEN ? createGistCardHost({ token: env.GIST_TOKEN }) : null;
if (!cardHost) console.warn('[agents] GIST_TOKEN not set: Agent Cards cannot be published yet.');
// Set further down once its key is proven on chain ("Try it live"); read by /v1/stats and the bot.
let demoCaller: DemoCaller | undefined;
let demoBusinessId: string | null = null;
const agentRepo = createAgentRepo(database.db);
const gateway = createRegistryGateway({ registry, grpc, network: env.CCD_NETWORK });
const agents = createAgentService({
  agents: agentRepo,
  businesses: repo,
  gateway,
  cardHost,
  network: env.CCD_NETWORK,
});

const anchorRepo = createAnchorRepo(database.db);
const signingKey = loadSealSigningKey(env.SEAL_SIGNING_KEY);
const agentKeys = createCachedMessageVerifier(grpc);
const sealRepo = createSealRepo(database.db);
const consentsRepo = createConsentsRepo(database.db);
const paymentsRepo = createPaymentsRepo(database.db);
// Concordium Web3 ID: Cachet's "Authorised AI Caller" credential registry (optional).
const credentials = env.W3ID_REGISTRY
  ? createCredentialChecker({
      grpc,
      registry: { ...parseContractAddress(env.W3ID_REGISTRY), metadataUrl: env.W3ID_CREDENTIAL_METADATA_URL },
    })
  : undefined;
if (credentials) console.log(`[w3id] credential registry ${env.W3ID_REGISTRY}`);

const seals = createSealService({
  ...(credentials ? { credentials } : {}),
  paymentFor: (sealId) => paymentsRepo.forSeal(sealId),
  seals: sealRepo,
  agents: agentRepo,
  businesses: repo,
  gateway,
  verifyMessage: agentKeys,
  inclusion: (kind, refId) => anchorRepo.inclusion(kind, refId),
  consentFor: (phoneHash, businessId) => consentsRepo.statusFor(phoneHash, businessId),
  registryUrl: registry.baseUrl,
  prefetchAccount: agentKeys.prefetch,
  kv,
  signingKey,
  callCodeSecret: env.CALL_CODE_SECRET,
  phonePepper: env.PHONE_PEPPER,
  network: env.CCD_NETWORK,
  pltTokenId: env.PLT_TOKEN_ID,
  webOrigin: env.WEB_ORIGIN,
});
console.log(`[seals] signing key ${signingKey.kid}`);

// Keep seal issuing fast: refresh on-chain agent records + AI account keys every 10 s.
const warmSeals = () =>
  seals
    .warm()
    .catch((err: unknown) =>
      console.error('[seals] warm-up failed:', err instanceof Error ? err.message : err),
    );
await warmSeals().then((n) => typeof n === 'number' && console.log(`[seals] warmed ${n} active agent(s)`));
setInterval(() => void warmSeals(), 10_000).unref();

const people = createPeopleRepo(database.db);
const familyRepo = createFamilyRepo(database.db);

// The sponsor account pays Cachet's on-chain fees: anchoring AND people's safe payments.
// Locally: a key file outside the repo. Hosted: the export's content in a secret setting (base64).
const sponsorKey = !env.CCD_SPONSOR_ADDRESS
  ? null
  : env.CCD_SPONSOR_KEY_B64
    ? loadAccountKeyFromBase64({
        base64: env.CCD_SPONSOR_KEY_B64,
        label: 'CCD_SPONSOR_KEY_B64',
        expectedAddress: env.CCD_SPONSOR_ADDRESS,
        network: env.CCD_NETWORK,
      })
    : env.CCD_SPONSOR_KEY_PATH
      ? await loadAccountKey({
          path: env.CCD_SPONSOR_KEY_PATH,
          expectedAddress: env.CCD_SPONSOR_ADDRESS,
          network: env.CCD_NETWORK,
          forbiddenDir: fileURLToPath(new URL('../../../', import.meta.url)),
        })
      : null;

// A wrong decimals setting would make every amount wrong by a factor of 10^n: check it on chain.
let decimalsOk = true;
try {
  const info = await grpc.getTokenInfo(TokenId.fromString(env.PLT_TOKEN_ID));
  if (info.state.decimals !== env.PLT_DECIMALS) {
    decimalsOk = false;
    console.error(
      `[pay] PLT_DECIMALS=${env.PLT_DECIMALS} but ${env.PLT_TOKEN_ID} has ${info.state.decimals} decimals on chain. Payments disabled.`,
    );
  }
} catch (err) {
  console.warn('[pay] could not check token decimals on chain:', err instanceof Error ? err.message : err);
}
// Safe payments (sponsored PLT transfers). A sponsored transfer uses the PAYER's nonce, so it never
// clashes with the sponsor's own anchoring transactions.
const pay =
  sponsorKey && env.CCD_SPONSOR_ADDRESS && decimalsOk
    ? createPayService({
        seals: sealRepo,
        agents: agentRepo,
        businesses: repo,
        readAgent: (tokenId) => gateway.readAgent(tokenId),
        payments: paymentsRepo,
        kv,
        pltTokenId: env.PLT_TOKEN_ID,
        decimals: env.PLT_DECIMALS,
        chain: {
          balanceRaw: (account, tokenId) => tokenBalanceRaw(grpc, account, tokenId),
          buildSponsoredTransfer: (input) =>
            buildSponsoredTransfer({
              ...input,
              client: grpc,
              sponsor: { address: env.CCD_SPONSOR_ADDRESS ?? '', signer: sponsorKey.signer },
            }),
          // Under the website proxy's time limit; the Mini App asks again while it's pending.
          finalizedSummary: (txHash) => finalizedSummary(grpc, txHash, 20_000),
          transferCheck: (input) => transferCheck(grpc, { ...input, decimals: env.PLT_DECIMALS }),
        },
      })
    : undefined;
if (!pay) console.warn('[pay] safe payments disabled: set CCD_SPONSOR_KEY_PATH and CCD_SPONSOR_ADDRESS');

// x402 seal billing (plan §13.1): every seal is prepaid in the payment token, to the treasury.
const x402Network = NETWORK_CONFIG[env.CCD_NETWORK].caip2 as `${string}:${string}`;
let facilitator: FacilitatorClient | null = null;
if (env.X402_FACILITATOR === 'hosted') {
  if (env.X402_FACILITATOR_URL && env.X402_FACILITATOR_API_KEY) {
    facilitator = createHostedFacilitator({
      url: env.X402_FACILITATOR_URL,
      apiKey: env.X402_FACILITATOR_API_KEY,
      authHeader: (key) =>
        env.X402_FACILITATOR_AUTH === 'x-api-key' ? { 'X-API-Key': key } : { Authorization: `Bearer ${key}` },
    });
  } else {
    console.warn('[x402] X402_FACILITATOR=hosted needs X402_FACILITATOR_URL and X402_FACILITATOR_API_KEY');
  }
} else if (sponsorKey && env.CCD_SPONSOR_ADDRESS) {
  facilitator = createLocalFacilitator({
    network: x402Network,
    sponsor: { address: env.CCD_SPONSOR_ADDRESS, signer: sponsorKey.signer },
    grpc: {
      host: env.CCD_GRPC_HOST ?? NETWORK_CONFIG[env.CCD_NETWORK].grpcHost,
      port: env.CCD_GRPC_PORT ?? NETWORK_CONFIG[env.CCD_NETWORK].grpcPort,
    },
  });
}
const billing =
  facilitator && env.CACHET_TREASURY_ADDRESS && decimalsOk
    ? createSealBilling({
        facilitator,
        network: x402Network,
        payTo: env.CACHET_TREASURY_ADDRESS,
        asset: env.PLT_TOKEN_ID,
        decimals: env.PLT_DECIMALS,
        sealPrice: env.SEAL_PRICE,
        agents: agentRepo,
        seals: sealRepo,
        findTransfers: (search) => findTokenTransfers(grpc, search),
        confirmTransfer: (txHash, search) => transferMatches(grpc, txHash, search),
      })
    : undefined;
if (billing) {
  billing
    .init()
    .then(() =>
      console.log(
        `[x402] seal billing ready: ${env.SEAL_PRICE} ${env.PLT_TOKEN_ID} per seal → treasury ${env.CACHET_TREASURY_ADDRESS?.slice(0, 6)}…, facilitator: ${env.X402_FACILITATOR}`,
      ),
    )
    .catch((err: unknown) =>
      console.warn(
        '[x402] facilitator not reachable yet (will retry on first payment):',
        err instanceof Error ? err.message : err,
      ),
    );
} else {
  console.warn('[x402] seal billing disabled: needs a facilitator and CACHET_TREASURY_ADDRESS');
}

// Risk scoring: many people reporting a company's own sealed calls suspends it automatically.
const reportsRepo = createReportsRepo(database.db);
const risk = createRiskEngine({
  source: createRiskSource(database.db),
  businesses: repo,
  endSeals: (businessId) => seals.endForBusiness(businessId, 'company_suspended'),
  // Only while the live demo is on, and only its own company: every other company follows the rule.
  exempt: (businessId) => demoCaller !== undefined && demoBusinessId === businessId,
  rule: {
    windowDays: env.RISK_WINDOW_DAYS,
    minReporters: env.RISK_MIN_REPORTERS,
    minShare: env.RISK_MIN_SHARE,
  },
});

// The sponsor pays every fee Cachet covers: watch its balance (health page + operator alert).
const sponsorWatch = env.CCD_SPONSOR_ADDRESS
  ? createSponsorWatch({
      balance: async () => Number((await getAccountSnapshot(grpc, env.CCD_SPONSOR_ADDRESS ?? '')).ccd),
      address: env.CCD_SPONSOR_ADDRESS,
      lowCcd: env.SPONSOR_LOW_CCD,
      kv,
      notify: env.OPERATOR_TELEGRAM_CHAT_ID
        ? async (text) => {
            if (bot) await bot.api.sendMessage(env.OPERATOR_TELEGRAM_CHAT_ID ?? 0, text);
          }
        : undefined,
    })
  : undefined;

const app = createApp({
  riskStatus: risk,
  network: env.CCD_NETWORK,
  version: pkg.version,
  kv,
  auth,
  repo,
  companyProof,
  agents,
  seals,
  signingKey,
  registryUrl: registry.baseUrl,
  webOrigin: env.WEB_ORIGIN,
  secureCookies: env.NODE_ENV === 'production',
  trustProxy: env.TRUST_PROXY,
  proxySecret: env.CACHET_PROXY_SECRET,
  ...(billing ? { x402: { billing, agents: agentRepo, credits: sealRepo } } : {}),
  ...(env.TELEGRAM_BOT_TOKEN
    ? {
        miniApp: {
          miniAppSecret: webAppSecret(env.TELEGRAM_BOT_TOKEN),
          people,
          sealRepo,
          family: familyRepo,
          pay,
          reports: reportsRepo,
          risk,
        },
      }
    : {}),
  stats: createPublicStats({
    source: createStatsSource(database.db),
    network: env.CCD_NETWORK,
    tryLive: () => demoCaller !== undefined && demoBusinessId !== null,
  }),
  companies: createCompanyDirectory({
    businesses: repo,
    agents: agentRepo,
    network: env.CCD_NETWORK,
    registryUrl: registry.baseUrl,
  }),
  apiKeys: createApiKeys({ repo: createApiKeyRepo(database.db) }),
  dashboard: createDashboard({
    source: createDashboardSource(database.db),
    network: env.CCD_NETWORK,
    webOrigin: env.WEB_ORIGIN,
    registryUrl: registry.baseUrl,
  }),
  checks: {
    database: () => database.ping(),
    verifier: () => verifier.health(),
    ...(sponsorWatch ? { sponsor: async () => sponsorWatch.healthy() } : {}),
  },
});

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port} (${env.CCD_NETWORK})`);
});
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `[api] port ${env.PORT} is already in use. Is another "pnpm dev" still running? Stop it first.`,
    );
  } else {
    console.error('[api] server error:', errText(err));
  }
  process.exit(1);
});

if (!(await verifier.health())) {
  console.warn(
    `[verifier] not reachable at ${env.VERIFIER_HEALTH_URL}. Company proofs won't work until it runs.`,
  );
}

// "Try it live" (/try in the bot): a real, registered demo AI caller run by this server. Its key must
// prove itself on chain first; if anything is off, the demo stays off and nothing else changes.
if (env.TRY_LIVE_AGENT_ADDRESS && env.TRY_LIVE_AGENT_KEY) {
  const demoAccount = env.TRY_LIVE_AGENT_ADDRESS;
  try {
    const key = loadAccountKeyFromSetting({
      value: env.TRY_LIVE_AGENT_KEY,
      label: 'TRY_LIVE_AGENT_KEY',
      expectedAddress: demoAccount,
      network: env.CCD_NETWORK,
    });
    if (!(await verifyKeyOnChain(grpc, key))) {
      console.warn('[try-live] off: TRY_LIVE_AGENT_KEY does not control TRY_LIVE_AGENT_ADDRESS on chain');
    } else {
      const findAgent = async () =>
        (await agentRepo.listActive()).find((a) => a.agentAccount === demoAccount) ?? null;
      demoCaller = createDemoCaller({
        apiBase: `http://127.0.0.1:${env.PORT}`,
        account: key.address,
        accountBase58: demoAccount,
        signer: key.signer,
        findAgent: async () => {
          const agent = await findAgent();
          demoBusinessId = agent?.businessId ?? null;
          return agent;
        },
        companyName: async (id) => (await repo.findById(id))?.legalName ?? null,
        network: x402Network,
        token: env.PLT_TOKEN_ID,
        decimals: env.PLT_DECIMALS,
      });
      const agent = await findAgent();
      demoBusinessId = agent?.businessId ?? null;
      // The company may finish (or revoke) its AI caller setup while the server runs.
      setInterval(() => {
        findAgent()
          .then((a) => (demoBusinessId = a?.businessId ?? null))
          .catch(() => undefined);
      }, 60_000).unref();
      console.log(
        agent
          ? `[try-live] on: demo AI caller "${agent.name}" (${demoAccount.slice(0, 6)}…)`
          : `[try-live] on, but ${demoAccount.slice(0, 6)}… is not an active AI caller yet (finish Setup in the dashboard)`,
      );
    }
  } catch (err) {
    console.warn('[try-live] off:', errText(err));
  }
}

const bot =
  env.TELEGRAM_BOT_TOKEN && !env.TELEGRAM_BOT_OFF
    ? createBot(env.TELEGRAM_BOT_TOKEN, {
        people,
        reports: reportsRepo,
        seals: sealRepo,
        family: familyRepo,
        consents: consentsRepo,
        businesses: repo,
        agents: agentRepo,
        kv,
        endSealsFrom: (phoneHash, businessId) =>
          seals.endForCallee(phoneHash, businessId, 'blocked_by_callee'),
        phoneCipher: createPhoneCipher(env.PHONE_ENC_KEY),
        phonePepper: env.PHONE_PEPPER,
        ...(demoCaller
          ? {
              tryLive: {
                demo: demoCaller,
                maxPerDay: env.TRY_LIVE_MAX_PER_DAY,
                company: async () =>
                  demoBusinessId ? ((await repo.findById(demoBusinessId))?.legalName ?? null) : null,
              },
            }
          : {}),
      })
    : undefined;
if (bot) {
  startBotPolling(bot, { miniAppUrl: env.MINIAPP_URL }).catch((err: unknown) => {
    console.error('[bot] could not start. Check TELEGRAM_BOT_TOKEN in .env.', err);
  });
  // Seal cards: the bot hears every new / closed seal instantly (Redis pub/sub).
  await createSealDelivery({
    bot,
    kv,
    people,
    seals: sealRepo,
    webOrigin: env.WEB_ORIGIN,
    network: env.CCD_NETWORK,
    miniAppUrl: env.MINIAPP_URL,
  }).start();
} else {
  console.log(
    env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_OFF
      ? '[bot] off (TELEGRAM_BOT_OFF): Mini App API only, no cards are sent'
      : '[bot] skipped: TELEGRAM_BOT_TOKEN is not set in .env',
  );
}

if (sponsorWatch) {
  setInterval(() => void sponsorWatch.tick(), 10 * 60_000).unref();
  setTimeout(() => void sponsorWatch.tick(), 5_000).unref();
}

// Anchoring worker: Merkle root of new seals/closings → RegisterData on chain, paid by the sponsor.
// The sponsor's TxSender must be the ONLY sender for that account in this process (nonce safety).
if (sponsorKey && env.CCD_SPONSOR_ADDRESS) {
  const sponsor = createTxSender({
    client: grpc,
    address: env.CCD_SPONSOR_ADDRESS,
    signer: sponsorKey.signer,
  });
  const anchoring = createAnchorWorker({
    repo: anchorRepo,
    sender: sponsor,
    kv,
    intervalSeconds: env.ANCHOR_INTERVAL_SECONDS,
  });
  const anchorTick = () =>
    anchoring
      .tick()
      .catch((err: unknown) =>
        console.error('[anchor] tick failed:', err instanceof Error ? err.message : err),
      );
  setInterval(() => void anchorTick(), 30_000).unref();
  void anchorTick();

  // Web3 ID: issue credentials to live AI callers, revoke for suspended companies (same sponsor queue).
  if (credentials) {
    const issuer = createCredentialIssuer({
      checker: credentials,
      sender: sponsor,
      kv,
      agents: agentRepo,
      businessStatus: async (id) => (await repo.findById(id))?.status ?? null,
    });
    const w3idTick = () =>
      issuer
        .tick()
        .catch((err: unknown) =>
          console.error('[w3id] tick failed:', err instanceof Error ? err.message : err),
        );
    setInterval(() => void w3idTick(), 5 * 60_000).unref();
    setTimeout(() => void w3idTick(), 20_000).unref();
  }
  console.log(
    `[worker] anchoring every ${env.ANCHOR_INTERVAL_SECONDS}s from sponsor ${env.CCD_SPONSOR_ADDRESS.slice(0, 6)}…`,
  );
} else {
  console.warn('[worker] anchoring disabled: set CCD_SPONSOR_KEY_PATH and CCD_SPONSOR_ADDRESS in .env');
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received, shutting down…`);
  setTimeout(() => process.exit(0), 3_000).unref();
  if (bot?.isRunning()) await bot.stop();
  await kv.close().catch(() => undefined);
  await database.close().catch(() => undefined);
  server.close(() => process.exit(0));
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
