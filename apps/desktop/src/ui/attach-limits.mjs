// The size limits for files added to a chat message. The main process decides what a file is from its content and
// enforces these (main/attachments.ts LIMITS; a test keeps the two equal). The window only refuses a file that is
// larger than every limit, before reading it: a 700 MB video was read into the window and handed over whole, which
// froze the window for a second and left the app using 900 MB more memory, only to be refused.
export const ATTACH_LIMITS = { image: 5_000_000, pdf: 10_000_000, text: 300_000 };
const MB = (n) => `${Math.round((n / 1_000_000) * 10) / 10} MB`;
export const NOT_ATTACHABLE = 'This kind of file cannot be attached. Images (PNG, JPEG, GIF, WebP), PDFs and text files work.';

// What to say about a file without reading it, or null when the main process should look at it. The type comes from
// the file's name, so it only picks the words; the size alone decides.
export function refuseBeforeReading(file) {
  const size = Number(file?.size) || 0;
  if (size <= Math.max(...Object.values(ATTACH_LIMITS))) return null;
  const type = String(file?.type || '').toLowerCase();
  if (type.startsWith('image/')) return `The file is too large: at most ${MB(ATTACH_LIMITS.image)} for images.`;
  if (type === 'application/pdf') return `The file is too large: at most ${MB(ATTACH_LIMITS.pdf)} for PDFs.`;
  if (type.startsWith('text/')) return `The file is too large: at most ${MB(ATTACH_LIMITS.text)} for text files.`;
  if (/^(video|audio)\//.test(type) || /zip|compressed|tar|octet-stream/.test(type)) return NOT_ATTACHABLE;
  return `The file is too large: at most ${MB(ATTACH_LIMITS.pdf)} for PDFs, ${MB(ATTACH_LIMITS.image)} for images and ${MB(ATTACH_LIMITS.text)} for text files.`;
}
