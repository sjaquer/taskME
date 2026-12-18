'use client';

import { Fragment } from 'react';
import { CheckSquare, Square } from 'lucide-react';
import { parseInlineSegments, parseNoteBlocks, type InlineSegment } from '@/lib/note-text';
import { cn } from '@/lib/utils';

export type ReadingScale = 'compact' | 'comfortable' | 'large';

const SCALE_CLASSES: Record<ReadingScale, string> = {
  compact: 'text-sm leading-relaxed',
  comfortable: 'text-base sm:text-[17px] leading-[1.75]',
  large: 'text-lg sm:text-[19px] leading-[1.85]',
};

function InlineContent({ text }: { text: string }) {
  const segments = parseInlineSegments(text);
  return (
    <>
      {segments.map((seg: InlineSegment, idx: number) => {
        switch (seg.type) {
          case 'bold':
            return (
              <strong key={idx} className="font-bold text-foreground">
                {seg.text}
              </strong>
            );
          case 'italic':
            return (
              <em key={idx} className="italic">
                {seg.text}
              </em>
            );
          case 'code':
            return (
              <code
                key={idx}
                className="rounded-md border border-border/60 bg-muted/50 px-1.5 py-0.5 font-mono text-[0.88em] text-foreground"
              >
                {seg.text}
              </code>
            );
          case 'link':
            return (
              <a
                key={idx}
                href={seg.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary break-all"
              >
                {seg.label}
              </a>
            );
          default:
            return <Fragment key={idx}>{seg.text}</Fragment>;
        }
      })}
    </>
  );
}

interface NoteReaderProps {
  content: string;
  scale?: ReadingScale;
  onToggleChecklist?: (lineIndex: number) => void;
  className?: string;
}

/**
 * Renderiza el contenido de una nota con tipografía cómoda, bloques Markdown ligeros
 * (títulos, listas, citas, código, enlaces) y casillas interactivas.
 */
export function NoteReader({
  content,
  scale = 'comfortable',
  onToggleChecklist,
  className,
}: NoteReaderProps) {
  const blocks = parseNoteBlocks(content);

  if (blocks.length === 0) {
    return <p className="text-sm italic text-muted-foreground">Esta nota aún no tiene contenido.</p>;
  }

  return (
    <div className={cn('space-y-4 text-foreground/90', SCALE_CLASSES[scale], className)}>
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading':
            if (block.level === 1) {
              return (
                <h2 key={index} className="pt-2 text-xl sm:text-2xl font-bold tracking-tight text-foreground">
                  <InlineContent text={block.text} />
                </h2>
              );
            }
            if (block.level === 2) {
              return (
                <h3 key={index} className="pt-1.5 text-lg sm:text-xl font-bold tracking-tight text-foreground">
                  <InlineContent text={block.text} />
                </h3>
              );
            }
            return (
              <h4 key={index} className="pt-1 text-base font-semibold text-foreground">
                <InlineContent text={block.text} />
              </h4>
            );

          case 'paragraph':
            return (
              <p key={index} className="whitespace-pre-wrap break-words">
                <InlineContent text={block.text} />
              </p>
            );

          case 'quote':
            return (
              <blockquote
                key={index}
                className="border-l-2 border-primary/60 bg-muted/20 py-2 pl-4 pr-3 rounded-r-xl italic text-muted-foreground space-y-1"
              >
                {block.lines.map((line, lineIdx) => (
                  <p key={lineIdx} className="whitespace-pre-wrap break-words">
                    <InlineContent text={line} />
                  </p>
                ))}
              </blockquote>
            );

          case 'bulletList':
            return (
              <ul key={index} className="list-disc pl-6 space-y-1.5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx} className="break-words">
                    <InlineContent text={item} />
                  </li>
                ))}
              </ul>
            );

          case 'orderedList':
            return (
              <ol key={index} className="list-decimal pl-6 space-y-1.5">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx} className="break-words">
                    <InlineContent text={item} />
                  </li>
                ))}
              </ol>
            );

          case 'checklist':
            return (
              <ul key={index} className="space-y-2">
                {block.items.map((item) => (
                  <li key={item.lineIndex}>
                    <button
                      type="button"
                      onClick={() => onToggleChecklist?.(item.lineIndex)}
                      disabled={!onToggleChecklist}
                      className={cn(
                        'flex w-full items-start gap-2.5 rounded-xl px-2 py-1 text-left transition-colors',
                        onToggleChecklist && 'hover:bg-muted/30 active:scale-[0.99]'
                      )}
                    >
                      {item.done ? (
                        <CheckSquare className="mt-1 h-4 w-4 shrink-0 text-primary" />
                      ) : (
                        <Square className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                      <span className={cn('min-w-0 flex-1 break-words', item.done && 'line-through text-muted-foreground')}>
                        <InlineContent text={item.text} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            );

          case 'codeBlock':
            return (
              <pre
                key={index}
                className="overflow-x-auto rounded-2xl border border-border bg-muted/30 p-4 font-mono text-xs sm:text-sm leading-relaxed text-foreground"
              >
                <code>{block.code}</code>
              </pre>
            );

          case 'hr':
            return <hr key={index} className="border-border/60 my-4" />;
        }
      })}
    </div>
  );
}
