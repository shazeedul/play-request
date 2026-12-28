// The part of Node's `timers` that xml2js uses.
export const setImmediate = (fn: () => void) => setTimeout(fn, 0);
export default { setImmediate };
