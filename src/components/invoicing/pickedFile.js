// A logo or a receipt is checked when it is picked, from the file itself, so
// a refusal comes before anything is staged or sent (system_3 #11510; #12304
// rulings 3 and 4). The limit and the sentences are the server's
// (aspirant-server invoicing_logo.go and invoicing_expense_receipt.go), said
// through the same refusal lines as its answer at upload. Like the server, the
// check goes by the first bytes, never by the name or the type the browser
// reports. The server keeps the last word at upload.
import { SENTENCES } from './refusals.js';

export const PICK_MAX_BYTES = 5 * 1024 * 1024;

const SIGNATURES = {
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpeg: [0xff, 0xd8, 0xff],
};

const ACCEPTED = { logo: ['png', 'jpeg'], receipt: ['pdf', 'png', 'jpeg'] };

// The line that refuses `file` as the form's `field` ('logo' or 'receipt'),
// or '' when the pick may be staged.
export async function pickRefusal(file, field) {
  if (file.size > PICK_MAX_BYTES) return SENTENCES.too_large({ field, limit: PICK_MAX_BYTES >> 20 });
  if (file.size === 0) return SENTENCES.empty_file({ field });
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const known = ACCEPTED[field].some((kind) => SIGNATURES[kind].every((byte, i) => head[i] === byte));
  return known ? '' : SENTENCES.unsupported_type({ field });
}
