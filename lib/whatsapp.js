// Splits a blob copied from WhatsApp into one task per line.
// Strips chat prefixes, bullets, numbering, and checkbox marks.
// Does not save anything — the screen shows a preview first.

const SYSTEM_LINE = new RegExp(
  [
    "^messages and calls are end-to-end encrypted\\b",
    "^<media omitted>$",
    "^media omitted$",
    "^this message was deleted$",
    "^you deleted this message$",
    "^<this message was edited>$",
    "^waiting for this message$",
    "^missed voice call$",
    "^missed video call$",
  ].join("|"),
  "i",
);

// [12/9/26, 10:31 AM] Ady:   and   12/9/26, 10:31 - Ady:
const PREFIX =
  /^(?:\[)?\d{1,4}[/.\\-]\d{1,2}[/.\\-]\d{1,4},?\s+\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[AaPp]\.?[Mm]\.?)?\]?(?:\s*[-–—])?\s+[^:\n]{1,80}:\s*/;

const BULLET =
  /^(?:[-*•·▪▫‣⁃–—]|\d{1,3}[.)]|[०-९]{1,3}[.)]|[\u2705\u2611\u2610\u2612\u2714\u2713\u274C\u274E\u25FB\u25FC\u25FD\u25FE\u2B1B\u2B1C](?:\uFE0F)?)\s*/u;

function cleanLine(line) {
  let text = line.replace(/[\u200B-\u200D\uFEFF\uFE0F]/g, "").trim();
  text = text.replace(PREFIX, "");
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(BULLET, "").trim();
    if (next === text) break;
    text = next;
  }
  return text.trim();
}

export function splitWhatsApp(input) {
  const raw = String(input ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const items = [];
  let skipped = 0;
  for (const line of raw.split("\n")) {
    const text = cleanLine(line);
    if (!text) {
      if (line.trim()) skipped += 1;
      continue;
    }
    if (SYSTEM_LINE.test(text)) {
      skipped += 1;
      continue;
    }
    items.push({ text, raw: line.trim() });
  }
  return { items, skipped };
}
