/** Smaller screens have no room for the app beside other things. There it gets a page of its own. */
const ROOM_FOR_DEMO = '(min-width: 48rem)';

const demo = document.querySelector<HTMLAnchorElement>('#demo');

demo?.addEventListener('click', (event) => {
  const wantsNewTab = event.ctrlKey || event.metaKey || event.shiftKey;
  if (wantsNewTab || !window.matchMedia(ROOM_FOR_DEMO).matches) return;
  event.preventDefault();
  const frame = document.createElement('iframe');
  frame.src = demo.href;
  frame.title = 'Demo of NoteSync';
  frame.className = 'window';
  demo.replaceWith(frame);
  frame.focus();
});
