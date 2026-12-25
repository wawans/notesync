// Runs before the first paint, so that a dark screen stays dark while the app loads. The app keeps
// the attribute up to date from then on (src/app/preferences.ts).
(() => {
  let theme;
  try {
    theme = JSON.parse(localStorage.getItem('notesync:preferences'))?.theme;
  } catch {
    // Nothing stored, or nothing readable.
  }
  const isDark =
    theme === 'dark' ||
    (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
})();
