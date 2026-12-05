// Validates HTML form fields and record IDs before they reach database queries.

// InputError messages are safe to show on forms and error pages.
export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Reject repeated or malformed inputs where the form expects one text value.
export function optionalText(value, label) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new InputError(`Check the value for ${label}.`);
  }
  return value.trim() || null;
}

export function requiredText(value, label) {
  const text = optionalText(value, label);
  if (text === null) throw new InputError(`Enter ${label}.`);
  return text;
}

export function numberField(value, label, { min, max = Infinity, integer = false }) {
  const text = requiredText(value, label);
  const number = Number(text);
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
      !Number.isFinite(number) || number < min || number > max ||
      (integer && !Number.isInteger(number))) {
    const range = max === Infinity ? `${min} or higher` : `from ${min} to ${max}`;
    throw new InputError(`Enter ${label} as ${integer ? 'a whole number' : 'a number'} ${range}.`);
  }
  return number;
}

export function choice(value, allowed, label) {
  if (!allowed.includes(value)) throw new InputError(`Select a valid ${label}.`);
  return value;
}

// Round-trip the date because JavaScript can normalize invalid dates into the next month.
export function dateField(value, label, { optional = false } = {}) {
  const date = optionalText(value, label);
  if (date === null && !optional) throw new InputError(`Set the ${label}.`);
  if (date === null) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000') ||
      !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new InputError(`Enter a valid ${label}.`);
  }
  return date;
}

// Keep PostgreSQL bigint IDs as strings to avoid rounding them in JavaScript.
export function recordId(value, label, status = 404) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) ||
      BigInt(value) > 9223372036854775807n) {
    throw new InputError(status === 404 ? `${label} not found.` : `Select a valid ${label}.`, status);
  }
  return value;
}

// The browser submits one value per column for each row, including blank rows.
export function formRows(body, fields, label) {
  const columns = fields.map(field => [].concat(body[field] ?? []));
  if (columns.some(column => column.length !== columns[0].length)) {
    throw new InputError(`Complete each ${label} row before saving.`);
  }
  return columns[0].map((_, index) => columns.map(column => column[index]));
}
