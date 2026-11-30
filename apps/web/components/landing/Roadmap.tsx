/** What comes after the hackathon. Everything here is clearly marked as not built yet. */
const NEXT = [
  {
    title: 'Cachet dialer',
    body: 'The warning appears right on the incoming-call screen, so nobody has to open Telegram.',
  },
  {
    title: 'Cachet Lamp',
    body: 'A small light at home for elderly parents: green for a verified call, red when no seal exists.',
  },
  { title: 'WhatsApp', body: 'Verified cards where most people already chat.' },
  {
    title: 'Voice-AI plugins',
    body: 'One integration with platforms like Bolna, Vapi or Twilio seals the calls of all their customers.',
  },
  {
    title: 'Mainnet',
    body: 'Real companies with Global FinReg identities and a regulated digital euro.',
  },
] as const;

export function Roadmap() {
  return (
    <section aria-labelledby="next-title" className="bg-bg">
      <div className="mx-auto max-w-[1200px] px-4 py-20 sm:px-6 sm:py-28">
        <p className="font-mono text-[13px] tracking-[0.16em] text-seal uppercase">What’s next</p>
        <h2
          id="next-title"
          className="mt-3 max-w-[22ch] text-[28px] leading-[1.1] font-semibold tracking-[-0.02em] sm:text-[44px]"
        >
          Built today. <em className="font-serif font-normal">Growing next.</em>
        </h2>
        <p className="mt-4 max-w-[60ch] text-lg text-ink-2">
          Not built yet: this is where Cachet goes after the hackathon.
        </p>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {NEXT.map((n) => (
            <li key={n.title} className="min-w-0 rounded-[20px] border border-line bg-surface p-6">
              <span className="inline-block rounded-full bg-seal-soft px-2.5 py-1 font-mono text-[12px] tracking-[0.08em] text-seal">
                NEXT
              </span>
              <h3 className="mt-4 text-[20px] font-semibold tracking-[-0.01em]">{n.title}</h3>
              <p className="mt-2 text-[16px] leading-relaxed text-ink-2">{n.body}</p>
            </li>
          ))}
          <li className="min-w-0 rounded-[20px] bg-seal-soft p-6">
            <span className="inline-block rounded-full bg-surface px-2.5 py-1 font-mono text-[12px] tracking-[0.08em] text-seal">
              LIVE NOW
            </span>
            <h3 className="mt-4 text-[20px] font-semibold tracking-[-0.01em]">On Concordium testnet today</h3>
            <p className="mt-2 text-[16px] leading-relaxed text-ink-2">
              This website, the Telegram bot and the open-source code on GitHub.
            </p>
          </li>
        </ul>
      </div>
    </section>
  );
}
