/* What whoever runs this copy wants everyone to know. The app uses this file as well. */

/** Finds the addresses in a text, without the punctuation behind them. Every second part is one. */
export const splitAtLinks = (text: string): string[] =>
  text.split(/(https?:\/\/\S*[^\s.,;:!?)"'’”])/);
