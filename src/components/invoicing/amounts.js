// One reader and one printer for every amount field of the invoices app
// (system_3 #12311, design ack c84933; D5). A money field takes an amount as
// a German bank or PayPal prints it ("1.250,00", "1 250,00", "€85"), never
// guesses, and prints it back with two decimals and a comma ("19,50"). A
// quantity takes the same marks, keeps a single mark as its decimal mark with
// up to three digits after it ("1.250" is 1,25, "1,333" is 1,333), and prints
// back as short as it can be ("1", "2,5").
//
// Values are whole cents (money) and whole thousandths (quantity), computed
// from the digits as strings: no float touches them.
//
// The VAT rate is not an amount and keeps its own check (api.js).

const PLACES = { money: 2, quantity: 3 };

function linesFor(kind, example) {
  if (kind === 'quantity') {
    return {
      digits: 'Enter the quantity in digits, for example 2,5.',
      minus: 'Enter the quantity without a minus sign.',
      places: 'Use at most three digits after the comma.',
    };
  }
  return {
    digits: `Enter the amount in digits, for example ${example}.`,
    minus: 'Enter the amount without a minus sign.',
    places: 'Use at most two digits after the comma.',
  };
}

// "1.250" or "12,345" in a money field: one mark, exactly three digits after
// it, a whole part of one to three digits that is not 0. The advice names
// both readings when the last digit is 0, else the one it cannot shorten.
function twoWayLine(typed, whole, frac) {
  const second =
    frac.endsWith('0')
      ? `Write ${whole}${frac} or ${whole},${frac.slice(0, 2)}.`
      : `Write ${whole}${frac}, or the amount with two digits after the comma.`;
  return `“${typed}” can be read two ways. ${second}`;
}

// A whole part as written: digits alone, or groups split by one kind of
// separator, the first of one to three digits and every other of three.
function wholeDigits(text, sep) {
  if (!sep) return /^\d*$/.test(text) ? text : null;
  const groups = text.split(sep);
  if (!/^\d{1,3}$/.test(groups[0])) return null;
  if (!groups.slice(1).every((g) => /^\d{3}$/.test(g))) return null;
  return groups.join('');
}

const refuse = (text) => ({ value: null, refusal: text });

/**
 * Read a typed amount or quantity.
 * @param {unknown} raw what the field holds
 * @param {'money'|'quantity'} kind
 * @param {{ example?: string }} [opts] the money lines' example (default 350,00)
 * @returns {{ value: number, refusal: null } | { value: null, refusal: string }}
 *   `value` in whole cents or thousandths. "0" is 0: "above zero" belongs to
 *   the dialogs that need it, not here.
 */
export function readAmount(raw, kind, opts = {}) {
  const places = PLACES[kind];
  const lines = linesFor(kind, opts.example || '350,00');
  const typed = String(raw ?? '').trim();
  // A copied amount may group with a no-break or narrow no-break space.
  let s = typed.replace(/[  ]/g, ' ');
  if (!s) return refuse(lines.digits);

  // A minus sign, before or after one "€".
  const minus = /^[-−]/;
  let negative = minus.test(s);
  if (negative) s = s.replace(minus, '').trim();
  // One "€" before or after, money only: a "€" in a quantity is refused.
  if (kind === 'money') {
    if (s.startsWith('€')) s = s.slice(1).trim();
    else if (s.endsWith('€')) s = s.slice(0, -1).trim();
  }
  if (!negative && minus.test(s)) {
    negative = true;
    s = s.replace(minus, '').trim();
  }
  if (negative) return refuse(lines.minus);
  if (!/^[\d., ]+$/.test(s)) return refuse(lines.digits);
  if (/\s{2,}/.test(s)) return refuse(lines.digits);

  const points = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  let whole;
  let frac = '';
  let group = null;

  if (points && commas) {
    // Both: the last one is the decimal mark, the other groups thousands.
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const other = dec === '.' ? ',' : '.';
    if ((dec === '.' ? points : commas) !== 1) return refuse(lines.digits);
    const at = s.lastIndexOf(dec);
    [whole, frac] = [s.slice(0, at), s.slice(at + 1)];
    if (whole.includes(' ')) return refuse(lines.digits);
    group = other;
  } else if (points + commas > 1) {
    // One kind of mark several times: it groups thousands.
    if (s.includes(' ')) return refuse(lines.digits);
    whole = s;
    group = points ? '.' : ',';
  } else if (points + commas === 1) {
    const at = s.search(/[.,]/);
    [whole, frac] = [s.slice(0, at), s.slice(at + 1)];
    if (/\s/.test(frac)) return refuse(lines.digits);
    if (!frac) return refuse(lines.digits);
    if (whole.includes(' ')) group = ' ';
    // Three digits after one mark, after a whole part of one to three
    // digits that is not 0, can be read two ways, in money only.
    if (kind === 'money' && frac.length === 3 && /^\d{1,3}$/.test(whole) && Number(whole) !== 0) {
      return refuse(twoWayLine(typed, whole, frac));
    }
  } else {
    whole = s;
    if (whole.includes(' ')) group = ' ';
  }

  const digits = wholeDigits(whole, group);
  if (digits === null) return refuse(lines.digits);
  if (!/^\d*$/.test(frac)) return refuse(lines.digits);
  if (!digits && !frac) return refuse(lines.digits);
  if (frac.length > places) return refuse(lines.places);

  const value = Number(digits || '0') * 10 ** places + Number(frac.padEnd(places, '0'));
  if (!Number.isSafeInteger(value)) return refuse(lines.digits);
  return { value, refusal: null };
}

/** The value only: whole cents or thousandths, or null when refused. */
export const amountValue = (raw, kind, opts) => readAmount(raw, kind, opts).value;

/**
 * Print a stored value back into its field: money as "19,50", "20,00",
 * "1250,00"; a quantity as short as it can be, "1", "2,5", "1,333".
 * Every string printed reads back unchanged through readAmount.
 */
export function showAmount(minor, kind) {
  const places = PLACES[kind];
  const n = Math.abs(Math.trunc(Number(minor || 0)));
  const whole = Math.floor(n / 10 ** places);
  let frac = String(n % 10 ** places).padStart(places, '0');
  if (kind === 'quantity') frac = frac.replace(/0+$/, '');
  return frac ? `${whole},${frac}` : String(whole);
}
