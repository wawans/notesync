import { toast } from 'sonner';
import type { Watcher } from './batches.ts';

/** Until it says for the first time how far it is. Screen readers read every change aloud. */
const PAUSE = 1000;

export interface Job extends Required<Watcher> {
  end(): void;
}

/** Shows how far something is that takes longer than a moment, and offers to stop it. */
export function startJob(name: string): Job {
  const controller = new AbortController();
  const { signal } = controller;
  const id = `job: ${name}`;
  let share = 0;
  const show = () => {
    if (signal.aborted) return;
    toast.loading(`${name}… ${Math.floor(share * 100)} %`, {
      id,
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Cancel', onClick: () => controller.abort() },
    });
  };
  const timer = setInterval(show, PAUSE);
  // Closing the page would stop it as well, but without a word.
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener('beforeunload', warn);
  return {
    signal,
    report: (done) => {
      share = done;
    },
    end: () => {
      clearInterval(timer);
      window.removeEventListener('beforeunload', warn);
      toast.dismiss(id);
    },
  };
}
