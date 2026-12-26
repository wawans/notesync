import { Component, type ReactNode } from 'react';
import { exportAll } from '@/app/actions.ts';
import { Button } from './ui.tsx';

function Trouble({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex h-full max-w-md flex-col items-start justify-center gap-3 p-6">
      <h1 className="text-lg font-semibold">{title}</h1>
      {children}
    </main>
  );
}

/** Without a database there is nothing to work with. Says what usually helps. */
export function StartError() {
  return (
    <Trouble title="NoteSync can’t store notes in this browser">
      <p className="text-soft">
        The browser refused access to its database. That happens in some private windows, when
        cookies and site data are blocked, or when the disk is full.
      </p>
      <Button look="primary" onClick={() => window.location.reload()}>
        Try again
      </Button>
    </Trouble>
  );
}

/** Starts with the list, in case the note that was open is the reason. */
function startAgain(): void {
  window.history.replaceState(null, '', '#/');
  window.location.reload();
}

/** Takes the place of the app when it breaks. Without this, the page would just be empty. */
export class CrashGuard extends Component<{ children: ReactNode }, { problem: string | null }> {
  override state: { problem: string | null } = { problem: null };

  static getDerivedStateFromError(error: unknown) {
    return { problem: String(error) };
  }

  override render() {
    const { problem } = this.state;
    if (problem === null) return this.props.children;
    return (
      <Trouble title="Something went wrong">
        <p className="text-soft">
          This is a mistake in NoteSync. Your notes are still stored on this device.
        </p>
        <pre className="max-h-40 w-full overflow-auto rounded-md bg-code p-3 font-mono text-xs whitespace-pre-wrap">
          {problem}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Button look="primary" onClick={startAgain}>
            Start again
          </Button>
          <Button onClick={() => void exportAll()}>Export everything</Button>
        </div>
      </Trouble>
    );
  }
}
