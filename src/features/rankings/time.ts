const dates = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function formatTime(stamp: string, seconds = false): string {
  const parts = dates.formatToParts(new Date(stamp));
  const part = (kind: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.find(entry => entry.type === kind)?.value;
    if (!value) throw new Error('Ranking timestamp could not be formatted.');
    return value;
  };
  return `${part('day')} ${part('month')} ${part('year')}, ${part('hour')}:${part('minute')}${seconds ? ':' + part('second') : ''}`;
}
