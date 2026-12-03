import type { Metadata } from 'next';
import { Block, SitePage } from '@/components/site/SitePage';
import { TRY_URL } from '@/components/landing/links';
import { getPublicStats } from '@/lib/server-api';

export const metadata: Metadata = {
  title: 'Try it live · Cachet',
  description:
    'Get a real verified AI call in your own Telegram in 30 seconds: a real seal, a real green card, recorded on Concordium.',
};

// Whether the live demo is on comes from the server; checked again every 30 seconds.
export const revalidate = 30;

const VIDEO_URL = 'https://youtu.be/awlF_zSdhR4';

export default async function TryPage() {
  const stats = await getPublicStats();
  const on = stats?.tryLive === true;
  return (
    <SitePage
      title="Try it live"
      intro={
        <p>
          Get a real verified AI call in your own Telegram, in 30 seconds. No app to install, no wallet, no
          crypto words.
        </p>
      }
    >
      <div className="flex flex-col gap-3">
        {on ? (
          <a
            href={TRY_URL}
            className="inline-flex min-h-12 w-fit items-center rounded-full bg-seal px-6 text-[17px] font-medium text-white shadow-[0_8px_20px_-8px_rgb(15_107_79/0.6)] transition-transform active:scale-[0.98]"
          >
            Start the live demo in Telegram
          </a>
        ) : (
          <p className="rounded-2xl border border-line bg-surface px-5 py-4 text-[16px] leading-relaxed text-ink-2">
            The live demo is resting right now. Meanwhile, watch a{' '}
            <a href={VIDEO_URL} className="font-medium text-ink underline underline-offset-4">
              real AI phone call with Cachet
            </a>{' '}
            (3 minutes).
          </p>
        )}
      </div>

      <Block title="What happens">
        <ol className="list-decimal space-y-1.5 pl-5">
          <li>
            The Cachet bot asks for your number. It is stored <strong>only encrypted</strong>, and /stop
            deletes it.
          </li>
          <li>
            Tap <strong>A verified company calls</strong>. A green card arrives with a 4-digit code, then the
            AI&apos;s first words: <strong>the same code</strong>.
          </li>
          <li>
            Tap <strong>Hang up</strong>. The card now says the call ended.
          </li>
          <li>
            Tap <strong>A scammer calls</strong>. No card arrives, and <strong>Is this call real?</strong>{' '}
            answers <strong>Not verified</strong>.
          </li>
          <li>
            Tap <strong>See the proof</strong> to check the seal yourself.
          </li>
        </ol>
      </Block>

      <Block title="What is real">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            The caller is a <strong>registered AI caller</strong> in Concordium&apos;s Agent Registry, owned
            by a test company that proved itself with a private Concordium ID proof.
          </li>
          <li>
            It asks for the seal like any company&apos;s AI: it <strong>signs with its own key</strong>,
            Cachet checks the registry live, and it <strong>pays €0.01 in test euros with x402</strong>.
          </li>
          <li>
            Your green card shows a <strong>signed seal</strong>. Within about 5 minutes it is{' '}
            <strong>recorded on Concordium</strong>, and the proof page links to the transaction.
          </li>
          <li>
            The scam call gets <strong>no seal at all</strong>: the &ldquo;Not verified&rdquo; answer is the
            same one a real person gets.
          </li>
        </ul>
      </Block>

      <Block title="What is a demo">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>No phone line.</strong> Telegram plays your phone, so anyone in any country can try it for
            free. A real AI phone call (with the voice saying the code) is in the{' '}
            <a href={VIDEO_URL} className="font-medium text-ink underline underline-offset-4">
              demo video
            </a>
            .
          </li>
          <li>
            It runs on the Concordium <strong>test network</strong>: the company is a test identity, and the
            money is the test euro EUDemo.
          </li>
        </ul>
      </Block>
    </SitePage>
  );
}
