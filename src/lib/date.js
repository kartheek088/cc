export const IST_TIMEZONE = 'Asia/Kolkata';

const istFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TIMEZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
  hour12: true,
});

export function formatIST(value) {
  if (!value) return '';
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) return '';
  return `${istFormatter.format(new Date(ts))} IST`;
}

export function toISTInputValue(value) {
  if (!value) return '';
  const ts = Date.parse(value);
  if (Number.isNaN(ts)) return '';
  // Convert UTC timestamp to +05:30 wall-clock string for datetime-local input
  const istMs = ts + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 16);
}

export function fromISTInputValue(localStr) {
  if (!localStr) return null;
  // Interpret YYYY-MM-DDTHH:mm as IST (+05:30)
  const isoWithOffset = `${localStr}:00+05:30`;
  const ts = Date.parse(isoWithOffset);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toISOString();
}
