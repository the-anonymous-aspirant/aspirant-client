// A PDF download's format and size (system_3 #13293, child B of #12915;
// design ack c83384, recorded under §3.159 Decision 2). Three downloads offer
// it: one invoice's PDF in the editor, the merged PDF of the ticked invoices,
// and the Book's PDF. PDF is the file as today; a picture format sends the
// same PDF to the server's export/image route (aspirant-server #13292) and
// saves its answer.
//
// Pure JavaScript, with no Vue, so a spec can import it.

// The Format options, in the ack's order (c83384 3). `wire` is the route's
// `format`; PDF has none, because it is never sent.
export const FORMATS = Object.freeze([
  { value: 'pdf', label: 'PDF', wire: '', ext: 'pdf' },
  { value: 'image-pdf', label: 'Image PDF', wire: 'pdf', ext: 'pdf' },
  { value: 'png', label: 'PNG', wire: 'png', ext: 'png' },
  { value: 'jpeg', label: 'JPEG', wire: 'jpeg', ext: 'jpg' },
]);

// The size presets, smallest first; `value` is the route's `max_kb`.
export const SIZES = Object.freeze([
  { value: '200', label: '200 KB', kb: 200 },
  { value: '500', label: '500 KB', kb: 500 },
  { value: '1024', label: '1 MB', kb: 1024 },
]);

// A first visit's choice (c83384 2).
export const DEFAULT_CHOICE = Object.freeze({ format: 'pdf', size: '200' });

const formatOf = (value) => FORMATS.find((f) => f.value === value) || FORMATS[0];
const sizeOf = (value) => SIZES.find((s) => s.value === value) || SIZES[0];

// Whether the format has a size to choose: PDF is the stored file, so no.
export const hasSize = (format) => formatOf(format).value !== 'pdf';

export const formatLabel = (format) => formatOf(format).label;

// The route's two fields for a picture choice, or null for PDF.
export function wireOf(choice) {
  const f = formatOf(choice && choice.format);
  if (!f.wire) return null;
  return { format: f.wire, max_kb: sizeOf(choice.size).value };
}

// The saved file's name: the PDF's own name with the format's extension.
// The Image PDF is a .pdf too, so it is told apart by "-Bild" (the file
// names are German, as the PDF's are).
export function fileNameFor(pdfName, choice) {
  const f = formatOf(choice && choice.format);
  if (f.value === 'pdf') return pdfName;
  const dot = pdfName.lastIndexOf('.');
  const stem = dot > 0 ? pdfName.slice(0, dot) : pdfName;
  return f.value === 'image-pdf' ? `${stem}-Bild.pdf` : `${stem}.${f.ext}`;
}

// The sentence a picture format adds under its button (c83384 1): the size
// and the shape, and for Image PDF what the format costs. '' for PDF.
export function captionTail(choice) {
  const f = formatOf(choice && choice.format);
  if (f.value === 'pdf') return '';
  const size = sizeOf(choice.size).label;
  if (f.value === 'image-pdf') return `The pages as pictures in one PDF, at most ${size}. Its text cannot be selected or searched.`;
  return `One image of every page, stacked, at most ${size}.`;
}

// A caption with the tail after it, as one text.
export function withTail(caption, choice) {
  const tail = captionTail(choice);
  if (!tail) return caption;
  if (!caption) return tail;
  return /[.!?]$/.test(caption) ? `${caption} ${tail}` : `${caption}. ${tail}`;
}

// The cannot_fit line (c83384 1; #12300 says what to do): the smallest
// preset at or above what the server reached, or PDF when none is.
export function cannotFitLine(smallestKb) {
  const kb = Math.ceil(Number(smallestKb) || 0);
  const lead = kb > 0 ? `This cannot be made smaller than ${kb} KB and stay readable.` : 'This cannot be made small enough and stay readable.';
  const next = kb > 0 ? SIZES.find((s) => s.kb >= kb) : null;
  return next ? `${lead} Choose ${next.label}.` : `${lead} Choose PDF, which keeps its own size.`;
}

// The choice is remembered per surface, in this browser (c83384 2): a view
// preference, not zir data. Storage can be missing or refuse; the choice is
// then the default and nothing breaks.
const KEY = (surface) => `invoicing.exportFormat.${surface}`;

export function rememberedChoice(surface) {
  try {
    const raw = window.localStorage.getItem(KEY(surface));
    if (!raw) return { ...DEFAULT_CHOICE };
    const v = JSON.parse(raw);
    return {
      format: FORMATS.some((f) => f.value === v.format) ? v.format : DEFAULT_CHOICE.format,
      size: SIZES.some((s) => s.value === v.size) ? v.size : DEFAULT_CHOICE.size,
    };
  } catch {
    return { ...DEFAULT_CHOICE };
  }
}

export function rememberChoice(surface, choice) {
  try {
    window.localStorage.setItem(KEY(surface), JSON.stringify({ format: choice.format, size: choice.size }));
  } catch {
    // Not kept: the next visit starts at the default.
  }
}
