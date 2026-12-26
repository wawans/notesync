/**
 * Scrolls to a place whose position is only an estimate until everything around it was drawn once.
 * Every try gets closer.
 */
export function settle(scroll: () => void): void {
  let tries = 6;
  const step = () => {
    scroll();
    if (--tries > 0) requestAnimationFrame(step);
  };
  step();
}
