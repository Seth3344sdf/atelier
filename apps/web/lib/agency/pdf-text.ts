/**
 * A small text extractor for guideline documents: plain text, Markdown, and PDFs whose text uses
 * a standard encoding. It reads the PDF's content streams (inflating them when compressed) and
 * collects the strings shown by the text operators.
 *
 * It does not handle PDFs that are scanned images or that use subset fonts with custom encodings;
 * those return too little readable text and the caller asks the person to paste the text instead.
 * The result is untrusted data: it is stored and shown, never executed or treated as instructions.
 */
import { inflateSync } from "node:zlib";

export const MAX_GUIDELINE_CHARS = 60_000;

export class UnreadableDocument extends Error {}

function decodePdfString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b" || n === "f") out += " ";
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1] ?? "")) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else if (n === "\n" || n === "\r") {
      // line continuation
    } else out += n;
  }
  return out;
}

function decodeHexString(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  const bytes = Buffer.from(clean.length % 2 ? `${clean}0` : clean, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    return s;
  }
  return bytes.toString("latin1");
}

function textFromContent(content: string): string {
  const out: string[] = [];
  const blocks = content.match(/BT[\s\S]*?ET/g) ?? [];
  for (const block of blocks) {
    let line = "";
    const re = /\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>|\bT\*|\bTd\b|\bTD\b|'|"/g;
    for (const m of block.matchAll(re)) {
      const tok = m[0];
      if (tok.startsWith("(")) line += decodePdfString(tok.slice(1, -1));
      else if (tok.startsWith("<")) line += decodeHexString(tok.slice(1, -1));
      else if (line && !line.endsWith(" ")) line += " ";
    }
    if (line.trim()) out.push(line.trim());
  }
  return out.join("\n");
}

export function extractPdfText(data: Buffer): string {
  const raw = data.toString("latin1");
  if (!raw.startsWith("%PDF")) throw new UnreadableDocument("That is not a PDF file");
  const parts: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const header = raw.slice(Math.max(0, m.index - 400), m.index);
    const dict = header.slice(header.lastIndexOf("<<"));
    if (/\/Subtype\s*\/Image|\/Type\s*\/XObject[\s\S]*\/Image/.test(dict)) continue;
    let body = data.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        body = inflateSync(body);
      } catch {
        continue;
      }
    }
    if (body.length > 5_000_000) continue;
    const text = textFromContent(body.toString("latin1"));
    if (text) parts.push(text);
    re.lastIndex = end;
  }
  return parts.join("\n");
}

const readable = (s: string) => (s.match(/[A-Za-z]{3,}/g) ?? []).length;

/** Text of a guideline file (.txt, .md or .pdf), cleaned and capped. Throws UnreadableDocument when there is none to read. */
export function extractGuidelineText(file: { name: string; mime: string; data: Buffer }): string {
  const isPdf = file.mime === "application/pdf" || /\.pdf$/i.test(file.name) || file.data.subarray(0, 4).toString("latin1") === "%PDF";
  const isText = /^text\//.test(file.mime) || /\.(txt|md|markdown)$/i.test(file.name);
  if (!isPdf && !isText) throw new UnreadableDocument("Upload a PDF, a .txt or a .md file");
  const text = (isPdf ? extractPdfText(file.data) : file.data.toString("utf8"))
    // Control characters and layout noise have no place in stored guideline text.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_GUIDELINE_CHARS);
  if (readable(text) < 8) {
    throw new UnreadableDocument(isPdf
      ? "We couldn't read text from that PDF (it may be scanned or use embedded fonts). Paste the guideline text instead."
      : "That file has no readable text");
  }
  return text;
}
