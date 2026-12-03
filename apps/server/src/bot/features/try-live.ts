import { randomInt } from 'node:crypto';
import { InlineKeyboard, type Bot, type Context } from 'grammy';
import { isWeakCode, type Seal } from '@cachet/shared/seal';
import { errText } from '../../infra/err-text';
import type { KvStore } from '../../infra/kv';
import type { SealRepo } from '../../seals/repo';
import type { DemoCaller } from '../../try-live/demo-caller';
import { DemoCallError } from '../../try-live/demo-caller';
import { copy } from '../copy';
import type { PeopleRepo, PersonRow } from '../people-repo';
import type { PhoneCipher } from '../phone-crypto';

export interface TryLiveDeps {
  people: PeopleRepo;
  seals: Pick<SealRepo, 'openForPhone'>;
  phoneCipher: PhoneCipher;
  kv: KvStore;
  /** Undefined = the live demo is off (the bot says so). */
  demo?: DemoCaller | undefined;
  /** Demo calls per day for everyone together. */
  maxPerDay: number;
  /** The company name the scam caller pretends to be (the demo company's own name). */
  demoCompany: () => Promise<string | null>;
  now: () => number;
}

/** Start payload for a website "Try it live" link: t.me/<bot>?start=try */
export const TRY_START_PAYLOAD = 'try';

/** A scam caller's made-up code: never a real code pattern, never the code of an open seal. */
export function scamCode(avoid: readonly string[], pick: (max: number) => number = randomInt): string {
  for (;;) {
    const code = String(pick(10_000)).padStart(4, '0');
    if (!isWeakCode(code) && !avoid.includes(code)) return code;
  }
}

/**
 * /try: the live demo, for judges and curious people (plan: "can a judge complete the core flow alone").
 *  - "A verified company calls": the demo AI caller gets a REAL seal for this person's number, the real
 *    green card arrives, the bot shows the AI's first sentence (same code), and the call ends.
 *  - "A scammer calls": no seal at all. The person asks /check and gets the real "not verified".
 */
export function createTryLiveFeature(deps: TryLiveDeps) {
  async function limited(key: string, max: number, windowSeconds: number): Promise<boolean> {
    const window = Math.floor(deps.now() / 1000 / windowSeconds);
    return (await deps.kv.incr(`bot:rl:${key}:${window}`, windowSeconds)) > max;
  }

  const introKeyboard = () =>
    new InlineKeyboard().text(copy.tryRealButton, 'try:real').row().text(copy.tryScamButton, 'try:scam');

  async function intro(ctx: Context) {
    if (!deps.demo) {
      await ctx.reply(copy.tryOff);
      return;
    }
    await ctx.reply(copy.tryIntro, { reply_markup: introKeyboard() });
  }

  async function real(ctx: Context, person: PersonRow) {
    const demo = deps.demo;
    if (!demo) {
      await ctx.reply(copy.tryOff);
      return;
    }
    if (await limited(`try:${person.tgUserId}`, 3, 600)) {
      await ctx.reply(copy.tryBusy);
      return;
    }
    if (await limited('try:all', deps.maxPerDay, 86_400)) {
      await ctx.reply(copy.tryDailyLimit);
      return;
    }
    const company = (await deps.demoCompany()) ?? 'A verified company';
    await ctx.reply(copy.tryCalling(company), { parse_mode: 'HTML' });
    let phone: string;
    try {
      phone = deps.phoneCipher.decrypt(person.phoneEnc);
    } catch (err) {
      console.error('[try-live] could not read a stored number:', errText(err));
      await ctx.reply(copy.tryFailed);
      return;
    }
    try {
      const { seal } = await demo.call(phone);
      // The green card is sent by the normal seal delivery, exactly like for a real call.
      // Give it a moment to land first, so the "voice" comes after the card, as in real life.
      await new Promise((r) => setTimeout(r, 1500));
      await ctx.reply(copy.tryRinging(seal.firstLine), {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text(copy.tryHangUpButton, `try:end:${seal.sealId}`)
          .url(copy.tryProofButton, seal.verifyUrl),
      });
    } catch (err) {
      console.warn('[try-live] demo call failed:', errText(err));
      await ctx.reply(
        err instanceof DemoCallError && err.code === 'no_test_euros' ? copy.tryNoEuros : copy.tryFailed,
      );
    }
  }

  async function scam(ctx: Context, person: PersonRow) {
    if (await limited(`try-scam:${person.tgUserId}`, 5, 600)) {
      await ctx.reply(copy.tryBusy);
      return;
    }
    const company = (await deps.demoCompany()) ?? 'your bank';
    const open = await deps.seals.openForPhone(person.phoneHash, new Date(deps.now()));
    const openCodes = open.map((row) => (JSON.parse(row.sealJson) as Seal).code.replace('-', ''));
    await ctx.reply(copy.tryScam(company, scamCode(openCodes)), {
      parse_mode: 'HTML',
      // "check" is the bot's normal "Is this call real?" button: the answer is the real one.
      reply_markup: new InlineKeyboard().text(copy.tryScamCheckButton, 'check'),
    });
  }

  return {
    intro,
    register(bot: Bot, needNumber: (ctx: Context) => Promise<void>) {
      bot.command('try', intro);
      bot.callbackQuery(/^try:(real|scam)$/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const person = await deps.people.byTelegramId(ctx.from.id);
        if (!person) {
          await needNumber(ctx);
          return;
        }
        if (ctx.match[1] === 'scam') {
          await scam(ctx, person);
          return;
        }
        // A double tap must not start two calls.
        const busyKey = `bot:try-busy:${person.tgUserId}`;
        if (!(await deps.kv.claim(busyKey, 60))) return;
        // The bot handles updates one by one: run the call in the background so a slow first seal
        // (the AI caller paying on chain) never holds up anyone else's /check.
        void real(ctx, person)
          .catch((err: unknown) => console.error('[try-live] demo call crashed:', errText(err)))
          .finally(() => void deps.kv.del(busyKey).catch(() => undefined));
      });
      bot.callbackQuery(/^try:end:([A-Za-z0-9_-]{6,80})$/, async (ctx) => {
        await ctx.answerCallbackQuery();
        const sealId = ctx.match[1] ?? '';
        // Remove "Hang up", keep "See the proof".
        const links = (ctx.callbackQuery.message?.reply_markup?.inline_keyboard ?? [])
          .map((row) => row.filter((button) => 'url' in button))
          .filter((row) => row.length > 0);
        await ctx
          .editMessageReplyMarkup(links.length > 0 ? { reply_markup: { inline_keyboard: links } } : {})
          .catch(() => undefined);
        // In the background, like the call itself: closing never holds up other people's updates.
        const demo = deps.demo;
        void (async () => {
          const ended = demo ? await demo.hangUp(sealId, 'completed') : false;
          await ctx.reply(ended ? copy.tryHungUp : copy.tryAgainHint, {
            reply_markup: new InlineKeyboard().text(copy.tryAgainButton, 'try:again'),
          });
        })().catch((err: unknown) => console.error('[try-live] hang up failed:', errText(err)));
      });
      bot.callbackQuery('try:again', async (ctx) => {
        await ctx.answerCallbackQuery();
        await intro(ctx);
      });
    },
  };
}
