import { useEffect } from 'react';
import { toast } from 'sonner';
import { setPreferences, usePreferences } from '@/app/preferences.ts';
import { useSync } from '@/app/services.ts';
import { splitAtLinks } from '../../server/announcement.ts';

const withLinks = (text: string) =>
  splitAtLinks(text).map((part, index) =>
    index % 2 === 0 ? (
      part
    ) : (
      <a
        key={part}
        href={part}
        target="_blank"
        rel="noreferrer"
        className="wrap-anywhere text-pencil underline underline-offset-2"
      >
        {part}
      </a>
    ),
  );

/** Shows what whoever runs this copy wants everyone to know, until someone closes it. */
export function Announcement(): null {
  const { announcement } = useSync();
  const { closedAnnouncement } = usePreferences();
  const text = announcement === closedAnnouncement ? null : announcement;
  useEffect(() => {
    if (!text) return;
    let isOver = false;
    const close = () => {
      if (!isOver) setPreferences({ closedAnnouncement: text });
    };
    const id = toast('Announcement', {
      description: withLinks(text),
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'OK', onClick: close },
      onDismiss: close,
    });
    return () => {
      // It was closed in another window, or there is something else to say by now.
      isOver = true;
      toast.dismiss(id);
    };
  }, [text]);
  return null;
}
