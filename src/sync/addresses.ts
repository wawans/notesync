import { findAddresses, isLocal, readAddress } from '../markdown/links.ts';

const ON_THE_WEB = /^http:\/\//i;

/**
 * Docs takes "Plan.md" for an address on the web and puts "http://" in front of it, and of every
 * other link to a note or file. This writes those the way they were before. New ones stay.
 */
export function mendAddresses(after: string, before: string): string {
  if (!after.includes('](http://')) return after;
  const known = new Map<string, string>();
  const onTheWeb: string[] = [];
  for (const { from, to, style } of findAddresses(before)) {
    const written = before.slice(from, to);
    if (style === 'html') continue;
    if (ON_THE_WEB.test(written)) onTheWeb.push(readAddress(written.replace(ON_THE_WEB, '')));
    else if (isLocal(written)) {
      known.set(readAddress(written), style === 'angle' ? `<${written}>` : written);
    }
  }
  // Nobody can tell which of the two it is then.
  for (const address of onTheWeb) known.delete(address);
  if (known.size === 0) return after;

  let text = '';
  let end = 0;
  for (const { from, to, style } of findAddresses(after)) {
    const written = after.slice(from, to);
    if (style !== 'bare' || !ON_THE_WEB.test(written)) continue;
    const own = known.get(readAddress(written.replace(ON_THE_WEB, '')));
    if (own === undefined) continue;
    text += after.slice(end, from) + own;
    end = to;
  }
  return text + after.slice(end);
}
