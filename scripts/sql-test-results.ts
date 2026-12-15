export function assertCompleteTap(output: string): void {
  const plans = [...output.matchAll(/^1\.\.(\d+)\s*$/gm)];
  const assertions = [...output.matchAll(/^ok\s+(\d+)(?:\s|$)/gm)];
  const planned = Number(plans[0]?.[1]);
  if (plans.length !== 1 || planned < 1 || !Number.isSafeInteger(planned) || assertions.length !== planned || assertions.some((match, index) => Number(match[1]) !== index + 1) || /^\s*(?:not ok\b|Bail out!)/im.test(output) || /^ok\b.*#\s*(?:skip|todo)\b/im.test(output)) {
    throw new Error('SQL assertions failed, were skipped, or did not complete their TAP plan.');
  }
}
