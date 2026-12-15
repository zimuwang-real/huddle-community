import { HuddleError } from "./errors";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // Vercel refuses request bodies over 4.5 MB
export const MAX_CONTEXT_CHARS = 100_000;
export const UPLOAD_ACCEPT = ".pdf,.txt,.md,.markdown,.csv,.json,.html,.htm";

const TEXT_TYPES = /\.(txt|md|markdown|csv|json|html?)$/i;

/**
 * The text of an uploaded course document. Huddle keeps only the text (what
 * agents read), not the file. PDFs are read page by page; Word and Google
 * Docs files should be exported as PDF or pasted.
 */
export async function extractUploadText(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new HuddleError("invalid", "That file is over 4 MB. Upload a smaller file or paste the relevant part.");
  let text: string;
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
    try {
      text = await pdfText(new Uint8Array(await file.arrayBuffer()));
    } catch {
      throw new HuddleError("invalid", "Couldn't read that PDF. Try another copy, or paste its text instead.");
    }
  } else if (TEXT_TYPES.test(file.name) || file.type.startsWith("text/")) {
    text = await file.text();
  } else {
    throw new HuddleError("invalid", "Upload a PDF or a text file (.txt, .md, .csv). For Word or Google Docs, export as PDF or paste the text.");
  }
  text = tidyText(text);
  if (!text) throw new HuddleError("invalid", "That file has no text Huddle can read (it may be a scanned image). Paste the text instead.");
  return text;
}

/** All of a PDF's text, pages joined. Throws if the PDF can't be read. */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  return (await extractText(await getDocumentProxy(bytes), { mergePages: true })).text;
}

/** Drops null characters, trailing spaces and runs of blank lines. */
export function tidyText(text: string) {
  return text.replace(/\u0000/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
