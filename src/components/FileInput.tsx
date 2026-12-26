import type { RefObject } from 'react';

/** Lets someone choose files. It is never visible, a button has to click on it. */
export function FileInput({
  inputRef,
  onPick,
  accept,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  onPick: (files: File[]) => void;
  accept?: string;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      hidden
      accept={accept}
      onChange={({ target }) => {
        const files = [...(target.files ?? [])];
        // Or else the same file could not be chosen a second time.
        target.value = '';
        if (files.length > 0) onPick(files);
      }}
    />
  );
}
