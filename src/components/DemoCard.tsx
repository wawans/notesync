import { isFramed } from '@/app/demo.ts';
import { buttonClass } from './ui.tsx';

/** Says where people have ended up, unless the homepage around the demo has said it already. */
export function DemoCard() {
  if (isFramed()) return null;
  return (
    <section
      aria-labelledby="demo-card"
      className="mx-2 mb-2 shrink-0 rounded-lg border border-line-strong bg-paper p-3 max-sm:mb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <h2 id="demo-card" className="font-semibold">
        This is a demo
      </h2>
      <p className="mt-0.5 mb-2.5 text-[0.8125rem] text-soft">
        Change what you like. Nothing in here is kept.
      </p>
      <a href="/app" className={buttonClass('primary')}>
        Start with your own notes
      </a>
    </section>
  );
}
