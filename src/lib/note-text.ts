/** Utilidades puras de edición, limpieza y lectura estructurada para Notas. */

export interface TextEditResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Envuelve (o desenvuelve si ya lo está) el rango seleccionado con `before` / `after`.
 * Si no hay selección, inserta `placeholder` seleccionado para escribir encima.
 */
export function applyWrapFormat(
  text: string,
  selStart: number,
  selEnd: number,
  before: string,
  after = before,
  placeholder = 'texto'
): TextEditResult {
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));
  const selected = text.slice(start, end);

  // Toggle si la selección ya incluye los delimitadores por fuera
  if (
    start >= before.length &&
    text.slice(start - before.length, start) === before &&
    text.slice(end, end + after.length) === after
  ) {
    const nextText = text.slice(0, start - before.length) + selected + text.slice(end + after.length);
    return {
      text: nextText,
      selectionStart: start - before.length,
      selectionEnd: end - before.length,
    };
  }

  // Toggle si los delimitadores están dentro de la selección
  if (selected.startsWith(before) && selected.endsWith(after) && selected.length >= before.length + after.length) {
    const inner = selected.slice(before.length, selected.length - after.length);
    const nextText = text.slice(0, start) + inner + text.slice(end);
    return {
      text: nextText,
      selectionStart: start,
      selectionEnd: start + inner.length,
    };
  }

  const content = selected || placeholder;
  const nextText = text.slice(0, start) + before + content + after + text.slice(end);
  return {
    text: nextText,
    selectionStart: start + before.length,
    selectionEnd: start + before.length + content.length,
  };
}

export type LinePrefixMode = 'h1' | 'h2' | 'bullet' | 'numbered' | 'checklist' | 'quote';

const PREFIX_MAP: Record<Exclude<LinePrefixMode, 'numbered'>, string> = {
  h1: '# ',
  h2: '## ',
  bullet: '- ',
  checklist: '- [ ] ',
  quote: '> ',
};

const ANY_LINE_PREFIX_RE = /^(#{1,3}\s+|-\s+\[(?: |x|X)\]\s+|[-*]\s+|\d+\.\s+|>\s+)/;

/**
 * Aplica o alterna un prefijo de línea (# , ## , - , - [ ] , > , 1. ) sobre todas
 * las líneas que tocan la selección actual.
 */
export function applyLinePrefix(
  text: string,
  selStart: number,
  selEnd: number,
  mode: LinePrefixMode
): TextEditResult {
  const start = Math.max(0, Math.min(selStart, text.length));
  const end = Math.max(start, Math.min(selEnd, text.length));

  const blockStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const rawBlockEnd = text.indexOf('\n', end);
  const blockEnd = rawBlockEnd === -1 ? text.length : rawBlockEnd;

  const block = text.slice(blockStart, blockEnd);
  const lines = block.split('\n');

  let updatedLines: string[];
  if (mode === 'numbered') {
    const allNumbered = lines.every((line) => line.trim() === '' || /^\d+\.\s+/.test(line));
    let n = 1;
    updatedLines = lines.map((line) => {
      if (allNumbered) return line.replace(/^\d+\.\s+/, '');
      if (line.trim() === '' && lines.length > 1) return line;
      const stripped = line.replace(ANY_LINE_PREFIX_RE, '');
      return `${n++}. ${stripped}`;
    });
  } else {
    const prefix = PREFIX_MAP[mode];
    const allHavePrefix = lines.every((line) => line.trim() === '' || line.startsWith(prefix));
    updatedLines = lines.map((line) => {
      if (allHavePrefix) return line.startsWith(prefix) ? line.slice(prefix.length) : line;
      if (line.trim() === '' && lines.length > 1) return line;
      const stripped = line.replace(ANY_LINE_PREFIX_RE, '');
      return `${prefix}${stripped}`;
    });
  }

  const replaced = updatedLines.join('\n');
  const nextText = text.slice(0, blockStart) + replaced + text.slice(blockEnd);
  return {
    text: nextText,
    selectionStart: blockStart,
    selectionEnd: blockStart + replaced.length,
  };
}

/** Limpia espacios repetidos, espacios al final de línea y saltos de línea excesivos. */
export function cleanNoteSpacing(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, '').replace(/([^\s])[ \t]{2,}/g, '$1 '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type TextCaseMode = 'sentence' | 'title' | 'upper' | 'lower';

/** Transforma mayúsculas/minúsculas de un fragmento o nota completa. */
export function convertTextCase(text: string, mode: TextCaseMode): string {
  switch (mode) {
    case 'upper':
      return text.toLocaleUpperCase('es');
    case 'lower':
      return text.toLocaleLowerCase('es');
    case 'title':
      return text
        .toLocaleLowerCase('es')
        .replace(/(^|[\s([{"'¿¡-])(\p{L})/gu, (_, sep: string, ch: string) => `${sep}${ch.toLocaleUpperCase('es')}`);
    case 'sentence':
      return text
        .toLocaleLowerCase('es')
        .replace(/(^\s*|[.!?…]\s+|\n+\s*)(?:[-*•]\s+|#{1,3}\s+|>\s+|-\s+\[[ x]\]\s+)?(\p{L})/gu, (match, _prefix, letter: string) => {
          const idx = match.lastIndexOf(letter);
          return match.slice(0, idx) + letter.toLocaleUpperCase('es') + match.slice(idx + letter.length);
        });
  }
}

export interface NoteStats {
  words: number;
  chars: number;
  lines: number;
  readingMinutes: number;
  checklistTotal: number;
  checklistDone: number;
}

/** Métricas rápidas de una nota (palabras, caracteres, tiempo de lectura y checklist). */
export function getNoteStats(text: string): NoteStats {
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const lines = text ? text.split('\n').length : 0;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 180));

  let checklistTotal = 0;
  let checklistDone = 0;
  for (const line of text.split('\n')) {
    const m = /^[-*]\s+\[( |x|X)\]\s+/.exec(line.trim());
    if (m) {
      checklistTotal += 1;
      if (m[1].toLowerCase() === 'x') checklistDone += 1;
    }
  }

  return {
    words,
    chars: text.length,
    lines,
    readingMinutes,
    checklistTotal,
    checklistDone,
  };
}

/** Alterna `- [ ]` ↔ `- [x]` en el índice de línea 0-based indicado. */
export function toggleChecklistLine(text: string, lineIndex: number): string {
  const lines = text.split('\n');
  const line = lines[lineIndex];
  if (line === undefined) return text;
  const updated = line.replace(/^(\s*[-*]\s+\[)( |x|X)(\]\s+.*)$/, (_, a: string, mark: string, b: string) => {
    return `${a}${mark === ' ' ? 'x' : ' '}${b}`;
  });
  if (updated === line) return text;
  lines[lineIndex] = updated;
  return lines.join('\n');
}

export type InlineSegment =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string };

/** Parseo seguro de formato inline (`**negrita**`, `*cursiva*`, `` `código` `` y URLs/links). */
export function parseInlineSegments(input: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const tokenRe = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', text: input.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      segments.push({ type: 'bold', text: token.slice(2, -2) });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      segments.push({ type: 'italic', text: token.slice(1, -1) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ type: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('[')) {
      const mdLink = /^\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (mdLink) segments.push({ type: 'link', label: mdLink[1], href: mdLink[2] });
      else segments.push({ type: 'text', text: token });
    } else {
      segments.push({ type: 'link', label: token, href: token });
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', text: input.slice(lastIndex) });
  }
  return segments;
}

export type NoteBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'bulletList'; items: string[] }
  | { type: 'orderedList'; items: string[] }
  | { type: 'checklist'; items: Array<{ text: string; done: boolean; lineIndex: number }> }
  | { type: 'codeBlock'; code: string }
  | { type: 'hr' };

/** Convierte texto de nota (Markdown ligero) en bloques seguros para renderizar en lectura. */
export function parseNoteBlocks(content: string): NoteBlock[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: NoteBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'codeBlock', code: codeLines.join('\n') });
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length as 1 | 2 | 3, text: heading[2] });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    if (/^[-*]\s+\[( |x|X)\]\s+/.test(trimmed)) {
      const items: Array<{ text: string; done: boolean; lineIndex: number }> = [];
      while (i < lines.length) {
        const m = /^[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(lines[i].trim());
        if (!m) break;
        items.push({ done: m[1].toLowerCase() === 'x', text: m[2], lineIndex: i });
        i += 1;
      }
      blocks.push({ type: 'checklist', items });
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^[-*•]\s+(.*)$/.exec(lines[i].trim());
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'bulletList', items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\d+\.\s+(.*)$/.exec(lines[i].trim());
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'orderedList', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^(-{3,}|\*{3,})$/.test(cur) ||
        /^(#{1,3})\s+/.test(cur) ||
        cur.startsWith('>') ||
        /^[-*]\s+\[( |x|X)\]\s+/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}
