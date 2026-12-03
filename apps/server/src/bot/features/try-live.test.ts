import { describe, expect, it, vi } from 'vitest';
import type { Update, UserFromGetMe } from 'grammy/types';
import { createMemoryAgentRepo } from '../../agents/repo';
import { createMemoryBusinessRepo } from '../../business/repo';
import { createMemoryKv } from '../../infra/kv';
import { createMemorySealRepo } from '../../seals/repo';
import type { DemoCaller } from '../../try-live/demo-caller';
import { DemoCallError } from '../../try-live/demo-caller';
import { createBot } from '../bot';
import { createMemoryConsentsRepo } from '../consents-repo';
import { createMemoryFamilyRepo } from '../family-repo';
import { createMemoryPeopleRepo } from '../people-repo';
import { createPhoneCipher } from '../phone-crypto';
import { createMemoryReportsRepo } from '../reports-repo';
import { scamCode } from './try-live';

const USER = 4242;
const PEPPER = 'test-pepper-0123456789abcdef0123456789';
const KEY = 'cd'.repeat(32);
const botInfo = {
  id: 1,
  is_bot: true,
  first_name: 'Cachet',
  username: 'CachetSealBot',
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as unknown as UserFromGetMe;

const SEAL = {
  sealId: '01KTRYLIVEDEMO0000000000AB',
  company: 'Trial Company',
  code: '47-21',
  spokenCode: 'four-seven, two-one',
  firstLine: "Hi, I'm Trial Company's AI assistant. Your Cachet code is four-seven, two-one.",
  issuedAt: '2026-12-03T10:00:00Z',
  expiresAt: '2026-12-03T10:15:00Z',
  verifyUrl: 'https://getcachet.site/v/01KTRYLIVEDEMO0000000000AB',
  creditsLeft: 99,
  x402Tx: null,
};

/** Let background work (the demo call runs detached from the update) finish. */
async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
}

/** Tap "A verified company calls" and let the whole demo call play out (incl. its 1.5 s pause). */
async function realCall(t: { tap: (data: string) => Promise<unknown> }) {
  await t.tap('try:real');
  await settle();
  await vi.advanceTimersByTimeAsync(2000);
  await settle();
}

function setup(demo?: Partial<DemoCaller>, maxPerDay = 100) {
  const clock = { t: Date.parse('2026-12-03T10:00:00Z') };
  const now = () => clock.t;
  const people = createMemoryPeopleRepo();
  const kv = createMemoryKv(now);
  const cipher = createPhoneCipher(KEY);
  const fakeDemo = {
    call: vi.fn(async () => ({ seal: SEAL, company: 'Trial Company' })),
    hangUp: vi.fn(async () => true),
    isOpen: vi.fn(() => true),
    ...demo,
  } as unknown as DemoCaller;
  const bot = createBot(
    '123:TEST',
    {
      people,
      reports: createMemoryReportsRepo(),
      seals: createMemorySealRepo(),
      family: createMemoryFamilyRepo((id) => people.byId(id)),
      consents: createMemoryConsentsRepo(),
      businesses: createMemoryBusinessRepo(),
      agents: createMemoryAgentRepo(),
      kv,
      phoneCipher: cipher,
      phonePepper: PEPPER,
      ...(demo === undefined
        ? {}
        : { tryLive: { demo: fakeDemo, maxPerDay, company: async () => 'Trial Company' } }),
      now,
    },
    { botInfo },
  );
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    const result =
      method === 'sendMessage'
        ? { message_id: calls.length, date: 0, chat: { id: USER, type: 'private' }, text: '' }
        : true;
    return { ok: true, result } as never;
  });
  let updateId = 1;
  const send = (u: Record<string, unknown>) =>
    bot.handleUpdate({ update_id: updateId++, ...u } as unknown as Update);
  const from = { id: USER, is_bot: false, first_name: 'Judge' };
  const chat = { id: USER, type: 'private', first_name: 'Judge' };
  const command = (text: string) =>
    send({
      message: {
        message_id: updateId,
        date: 0,
        chat,
        from,
        text,
        entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]?.length ?? text.length }],
      },
    });
  const contact = () =>
    send({
      message: {
        message_id: updateId,
        date: 0,
        chat,
        from,
        contact: { phone_number: '4915112345678', first_name: 'J', user_id: USER },
      },
    });
  const tap = (data: string, markup?: Record<string, unknown>) =>
    send({
      callback_query: {
        id: `cb${updateId}`,
        from,
        chat_instance: 'ci',
        data,
        message: { message_id: 9, date: 0, chat, text: 'x', ...(markup ? { reply_markup: markup } : {}) },
      },
    });
  const texts = () => calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.payload['text']));
  return { command, contact, tap, texts, calls, fakeDemo, clock };
}

describe('/try: the live demo', () => {
  it('says the demo is off when no demo AI caller is set up', async () => {
    const t = setup();
    await t.command('/try');
    expect(t.texts().at(-1)).toContain('resting');
  });

  it('asks for the number first, then opens the demo right after it is shared (website link)', async () => {
    const t = setup({});
    await t.command('/start try');
    expect(t.texts().at(-1)).toContain('Share your number');
    await t.contact();
    expect(t.texts().at(-1)).toContain('Try Cachet live');
  });

  it('a verified call: seals a REAL call to the person, then shows the AI first words with the code', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const t = setup({});
      await t.command('/start');
      await t.contact();
      await realCall(t);
      expect(t.fakeDemo.call).toHaveBeenCalledWith('+4915112345678');
      const last = t.calls.filter((c) => c.method === 'sendMessage').at(-1);
      expect(String(last?.payload['text'])).toContain('four-seven, two-one');
      expect(JSON.stringify(last?.payload['reply_markup'])).toContain(`try:end:${SEAL.sealId}`);
      expect(JSON.stringify(last?.payload['reply_markup'])).toContain(SEAL.verifyUrl);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a double tap starts only one call', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const t = setup({});
      await t.command('/start');
      await t.contact();
      await t.tap('try:real');
      await t.tap('try:real');
      await settle();
      await vi.advanceTimersByTimeAsync(2000);
      await settle();
      expect(t.fakeDemo.call).toHaveBeenCalledTimes(1);
      // Once it has finished, the next tap works again.
      await realCall(t);
      expect(t.fakeDemo.call).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hang up closes the demo seal', async () => {
    const t = setup({});
    await t.command('/start');
    await t.contact();
    await t.tap(`try:end:${SEAL.sealId}`, {
      inline_keyboard: [
        [
          { text: 'Hang up', callback_data: `try:end:${SEAL.sealId}` },
          { text: 'See the proof ↗', url: SEAL.verifyUrl },
        ],
      ],
    });
    await settle();
    expect(t.fakeDemo.hangUp).toHaveBeenCalledWith(SEAL.sealId, 'completed');
    expect(t.texts().at(-1)).toContain('hung up');
    // "Hang up" is gone, the proof link stays.
    const edit = t.calls.find((c) => c.method === 'editMessageReplyMarkup');
    expect(JSON.stringify(edit?.payload['reply_markup'])).toContain(SEAL.verifyUrl);
    expect(JSON.stringify(edit?.payload['reply_markup'])).not.toContain('try:end');
  });

  it('a scam call: no seal is made, and the real "Is this call real?" check is offered', async () => {
    const t = setup({});
    await t.command('/start');
    await t.contact();
    await t.tap('try:scam');
    expect(t.fakeDemo.call).not.toHaveBeenCalled();
    const last = t.calls.filter((c) => c.method === 'sendMessage').at(-1);
    expect(String(last?.payload['text'])).toContain('Trial Company');
    expect(JSON.stringify(last?.payload['reply_markup'])).toContain('"check"');
  });

  it('says plainly when the demo AI caller has no test euros left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const t = setup({
        call: vi.fn(async () => {
          throw new DemoCallError('no_test_euros', 'payment failed');
        }),
      });
      await t.command('/start');
      await t.contact();
      await realCall(t);
      expect(t.texts().at(-1)).toContain("can't pay");
    } finally {
      vi.useRealTimers();
    }
  });

  it('limits demo calls per person and per day', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const t = setup({}, 100);
      await t.command('/start');
      await t.contact();
      for (let i = 0; i < 3; i++) await realCall(t);
      await realCall(t);
      expect(t.texts().at(-1)).toContain('Please wait');
      expect(t.fakeDemo.call).toHaveBeenCalledTimes(3);

      const daily = setup({}, 1);
      await daily.command('/start');
      await daily.contact();
      await realCall(daily);
      await realCall(daily);
      expect(daily.texts().at(-1)).toContain('today');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('scamCode', () => {
  it('never repeats an open seal code and never makes a weak code', () => {
    const picks = [1111, 4721, 1234, 5093];
    const pick = () => picks.shift() ?? 9999;
    expect(scamCode(['4721'], pick)).toBe('5093');
  });
});
