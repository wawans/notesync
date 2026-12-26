/** The homepage shows the app with a few example notes, at this address. Nothing in there is kept. */
export const isDemo = window.location.pathname === '/demo';

/** Whether the demo is a part of the homepage, and not a page of its own. */
export const isFramed = (): boolean => window.parent !== window;
