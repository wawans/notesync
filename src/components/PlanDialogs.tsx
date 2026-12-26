import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { closeDialog } from '@/app/dialogs.ts';
import { connectDrive } from '@/app/outside.ts';
import { askForPlan, buy, canBuy, countNotes, isPaid, usePlan } from '@/app/plan.ts';
import { useLibrary, useSync } from '@/app/services.ts';
import { fetchPrices, savePrices } from '@/sync/session.ts';
import {
  CURRENCIES,
  FIRST_OFFERS,
  findMistake,
  formatPrice,
  type OfferName,
  type Offers,
  type PriceSettings,
} from '../../server/offers.ts';
import { Button, Modal } from './ui.tsx';

/* ----------------------------------------------------------------- plans */

const OFFER_TEXTS: Record<OfferName, { each: string; text: string }> = {
  yearly: { each: 'a year', text: 'Renews every year. You can cancel at any time.' },
  once: { each: 'once', text: 'No renewal, no second payment.' },
};

function OfferButton({
  name,
  offers,
  isBusy,
  onChoose,
}: {
  name: OfferName;
  offers: Offers;
  isBusy: boolean;
  onChoose: () => void;
}) {
  const price = offers[name];
  if (price === null) return null;
  const { each, text } = OFFER_TEXTS[name];
  return (
    <button
      type="button"
      disabled={isBusy}
      onClick={onChoose}
      className="block w-full rounded-lg border border-line-strong px-4 py-3 text-left hover:border-pencil hover:bg-wash disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="block text-[0.9375rem]">
        <b className="text-lg font-semibold text-pencil">{formatPrice(price, offers.currency)}</b>{' '}
        {each}
      </span>
      <span className="block text-[0.8125rem] text-soft">{text}</span>
    </button>
  );
}

/** Opens when the free notes are used up, or from the settings. */
export function PlansDialog({ isOpen }: { isOpen: boolean }) {
  useLibrary();
  const plan = usePlan();
  const { phase } = useSync();
  const [isBusy, setIsBusy] = useState(false);
  const { offers } = plan;
  const hasPlan = isPaid(plan);

  useEffect(() => {
    // They may have bought it on another device, or the prices are not the same any more.
    askForPlan().catch(() => {});
  }, []);

  const isPointless = hasPlan || !offers;
  useEffect(() => {
    if (!isOpen || !isPointless) return;
    closeDialog();
    toast.success('There is room for as many notes as you like.');
  }, [isOpen, isPointless]);

  if (!offers) return null;
  const count = countNotes();
  const free = offers.freeNotes.toLocaleString();
  const isFull = count >= offers.freeNotes;
  const choose = (name: OfferName) => {
    setIsBusy(true);
    void buy(name).finally(() => setIsBusy(false));
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title={isFull ? 'Your free notes are used up' : 'NoteSync Unlimited'}
      className="max-w-md"
    >
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-5">
        <p className="text-soft">
          {isFull
            ? `You have ${count.toLocaleString()} notes, and the free plan holds ${free}. Everything you have goes on working: you can read, change, sync and export all of it. For new notes, choose a plan, or move old ones to the trash.`
            : `The free plan holds ${free} notes, and you have ${count.toLocaleString()}. With one of these plans, you can have as many as you like. Nothing else is different.`}
        </p>
        {canBuy(phase) ? (
          <div className="space-y-2">
            <OfferButton
              name="yearly"
              offers={offers}
              isBusy={isBusy}
              onChoose={() => choose('yearly')}
            />
            <OfferButton
              name="once"
              offers={offers}
              isBusy={isBusy}
              onChoose={() => choose('once')}
            />
          </div>
        ) : (
          <div className="space-y-3 rounded-lg bg-desk px-4 py-3">
            <p>
              A plan costs {describeOffers(offers)}. It belongs to your Google account, so that it
              works on all your devices. Connect Google Drive first.
            </p>
            <Button look="primary" onClick={() => void connectDrive()}>
              Connect Google Drive
            </Button>
          </div>
        )}
        <p className="text-[0.8125rem] text-faint">
          You pay on a page of Polar, which sells NoteSync for us. Sales tax can be added, depending
          on your country, and you see the total before you pay. If you change your mind, you get
          your money back within 14 days.{' '}
          <a href="/terms" target="_blank" rel="noreferrer" className="underline">
            Terms
          </a>
        </p>
      </div>
    </Modal>
  );
}

function describeOffers({ currency, yearly, once }: Offers): string {
  const parts = [
    yearly !== null && `${formatPrice(yearly, currency)} a year`,
    once !== null && `${formatPrice(once, currency)} once`,
  ];
  return parts.filter(Boolean).join(' or ');
}

/* ---------------------------------------------------------------- prices */

const fieldClass =
  'h-9 rounded-md border border-line-strong bg-paper px-3 outline-none focus:border-pencil pointer-coarse:h-11 pointer-coarse:text-base';

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string, hintId: string | undefined) => ReactNode;
}) {
  const id = useId();
  const hintId = hint && `${id}-hint`;
  return (
    <div className="grid grid-cols-[1fr_11rem] items-center gap-x-4">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children(id, hintId)}
      {hint && (
        <p id={hintId} className="col-span-full mt-0.5 text-[0.8125rem] text-faint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Turns "19,50" and "19.50" into a number. Empty means that it is not for sale. */
function readPrice(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  return trimmed ? Number(trimmed) : null;
}

const currencyNames = new Intl.DisplayNames('en', { type: 'currency' });

function PriceForm({ settings }: { settings: PriceSettings }) {
  const start = settings.isSaved
    ? settings.offers
    : { ...FIRST_OFFERS, currency: settings.offers.currency };
  const [yearly, setYearly] = useState(String(start.yearly ?? ''));
  const [once, setOnce] = useState(String(start.once ?? ''));
  const [currency, setCurrency] = useState(start.currency);
  const [freeNotes, setFreeNotes] = useState(String(start.freeNotes));
  const [problem, setProblem] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const offers: Offers = {
      currency,
      freeNotes: Number(freeNotes || Number.NaN),
      yearly: readPrice(yearly),
      once: readPrice(once),
    };
    const mistake = findMistake(offers);
    setProblem(mistake ?? '');
    if (mistake) return;
    setIsBusy(true);
    try {
      await savePrices(offers);
      await askForPlan().catch(() => {});
      closeDialog();
      toast.success('The prices are saved.', {
        description: 'They are valid from now on, here and on the homepage.',
      });
    } catch (error) {
      setProblem(
        (error instanceof Error && error.message) || 'The prices could not be saved. Try again.',
      );
      setIsBusy(false);
    }
  };

  const choices = [...new Set([start.currency, ...CURRENCIES])].sort();
  return (
    <form noValidate className="space-y-4" onSubmit={(event) => void save(event)}>
      <Field label="Price for one year">
        {(id) => (
          <input
            id={id}
            inputMode="decimal"
            value={yearly}
            onChange={(event) => setYearly(event.target.value)}
            className={fieldClass}
          />
        )}
      </Field>
      <Field
        label="Price for paying once"
        hint="Leave one of them empty, and it is no longer for sale. Without both, NoteSync is free and has no limit."
      >
        {(id, hintId) => (
          <input
            id={id}
            aria-describedby={hintId}
            inputMode="decimal"
            value={once}
            onChange={(event) => setOnce(event.target.value)}
            className={fieldClass}
          />
        )}
      </Field>
      <Field
        label="Currency"
        hint="This is the default currency of your organization in Polar. It changes there as well."
      >
        {(id, hintId) => (
          <select
            id={id}
            aria-describedby={hintId}
            value={currency}
            onChange={(event) => setCurrency(event.target.value)}
            className={fieldClass}
          >
            {choices.map((code) => (
              <option key={code} value={code}>
                {code.toUpperCase()}, {currencyNames.of(code.toUpperCase())}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Free notes" hint="How many notes people can have without paying.">
        {(id, hintId) => (
          <input
            id={id}
            aria-describedby={hintId}
            inputMode="numeric"
            value={freeNotes}
            onChange={(event) => setFreeNotes(event.target.value)}
            className={fieldClass}
          />
        )}
      </Field>
      <p className="border-t border-line pt-4 text-[0.8125rem] text-soft">
        New prices are for new customers. People who pay every year keep the price they have signed
        up for. In most countries, the price includes the tax.
      </p>
      {problem && (
        <p role="alert" className="rounded-md bg-red-wash px-3 py-2">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button look="primary" type="submit" disabled={isBusy}>
          {isBusy ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** For the admin: what NoteSync costs here. */
export function PricesDialog({ isOpen }: { isOpen: boolean }) {
  const [settings, setSettings] = useState<PriceSettings | null>(null);
  const [problem, setProblem] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fetchPrices().then(setSettings, (error: Error) =>
      setProblem(error.message || 'The prices can’t be loaded right now.'),
    );
  }, []);
  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title="Prices"
      className="max-w-md"
      initialFocus={bodyRef}
    >
      <div
        ref={bodyRef}
        tabIndex={-1}
        className="min-h-0 space-y-4 overflow-y-auto px-5 pb-5 outline-none"
      >
        {settings?.isTest && (
          <p className="rounded-md bg-wash px-3 py-2">
            This is a test shop. People can try to buy, but no money changes hands.
          </p>
        )}
        {settings && !settings.canSell && (
          <p className="rounded-md bg-red-wash px-3 py-2">
            Polar has not allowed your organization to take payments yet. Its dashboard says what is
            missing.
          </p>
        )}
        {settings ? (
          <PriceForm settings={settings} />
        ) : (
          <p className={problem ? 'text-red' : 'text-soft'}>{problem || 'Loading…'}</p>
        )}
      </div>
    </Modal>
  );
}
