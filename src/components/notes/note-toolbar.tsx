'use client';

import { useState } from 'react';
import {
  Bold,
  Check,
  CheckSquare,
  Copy,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Type,
  Undo2,
} from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { VoiceButton } from '@/components/forms/voice-button';
import type { LinePrefixMode, TextCaseMode } from '@/lib/note-text';
import { cn } from '@/lib/utils';

interface NoteToolbarProps {
  onWrap: (before: string, after?: string, placeholder?: string) => void;
  onPrefix: (mode: LinePrefixMode) => void;
  onCleanSpacing: () => void;
  onCaseChange: (mode: TextCaseMode) => void;
  onCopy: () => void;
  onUndo: () => void;
  canUndo: boolean;
  onVoiceText: (text: string) => void;
  hasSelection: boolean;
  copied: boolean;
}

const CASE_OPTIONS: Array<{ mode: TextCaseMode; label: string }> = [
  { mode: 'sentence', label: 'Tipo oración' },
  { mode: 'title', label: 'Tipo Título' },
  { mode: 'upper', label: 'MAYÚSCULAS' },
  { mode: 'lower', label: 'minúsculas' },
];

function ToolBtn({
  label,
  onClick,
  disabled,
  active,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()} // Conserva la selección del textarea al tocar el botón
      onClick={onClick}
      className={cn(
        'flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors',
        active
          ? 'bg-primary/15 text-primary'
          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        'disabled:pointer-events-none disabled:opacity-35',
        className
      )}
    >
      {children}
    </button>
  );
}

/** Barra de herramientas de formato, limpieza de texto y dictado (sin IA en cliente). */
export function NoteToolbar({
  onWrap,
  onPrefix,
  onCleanSpacing,
  onCaseChange,
  onCopy,
  onUndo,
  canUndo,
  onVoiceText,
  hasSelection,
  copied,
}: NoteToolbarProps) {
  const [caseOpen, setCaseOpen] = useState(false);

  return (
    <div
      role="toolbar"
      aria-label="Herramientas de texto y redacción"
      className="border-b border-border/50 bg-background/90 backdrop-blur-xl"
    >
      <div className="mx-auto flex w-full max-w-3xl items-center gap-0.5 overflow-x-auto scrollbar-hide px-3 sm:px-6 py-1.5">
        <ToolBtn label="Título grande" onClick={() => onPrefix('h1')}>
          <Heading1 className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Subtítulo" onClick={() => onPrefix('h2')}>
          <Heading2 className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Negrita" onClick={() => onWrap('**', '**', 'negrita')}>
          <Bold className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Cursiva" onClick={() => onWrap('*', '*', 'cursiva')}>
          <Italic className="h-4 w-4" />
        </ToolBtn>

        <div className="mx-1.5 h-4 w-px shrink-0 bg-border/70" />

        <ToolBtn label="Lista con viñetas" onClick={() => onPrefix('bullet')}>
          <List className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Lista numerada" onClick={() => onPrefix('numbered')}>
          <ListOrdered className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Lista de casillas" onClick={() => onPrefix('checklist')}>
          <CheckSquare className="h-4 w-4" />
        </ToolBtn>
        <ToolBtn label="Cita" onClick={() => onPrefix('quote')}>
          <Quote className="h-4 w-4" />
        </ToolBtn>

        <div className="mx-1.5 h-4 w-px shrink-0 bg-border/70" />

        <ToolBtn label="Limpiar espacios y saltos" onClick={onCleanSpacing}>
          <RemoveFormatting className="h-4 w-4" />
        </ToolBtn>

        <Popover open={caseOpen} onOpenChange={setCaseOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="Cambiar mayúsculas y minúsculas"
              aria-label="Cambiar mayúsculas y minúsculas"
              onMouseDown={(e) => e.preventDefault()}
              className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            >
              <Type className="h-4 w-4" />
              <span className="hidden sm:inline">Aa</span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-44 p-1.5 z-[110]">
            <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              {hasSelection ? 'Aplicar a selección' : 'Aplicar a toda la nota'}
            </p>
            {CASE_OPTIONS.map((opt) => (
              <button
                key={opt.mode}
                type="button"
                onClick={() => {
                  onCaseChange(opt.mode);
                  setCaseOpen(false);
                }}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-muted/60"
              >
                {opt.label}
              </button>
            ))}
          </PopoverContent>
        </Popover>

        <ToolBtn label="Deshacer último cambio de formato" onClick={onUndo} disabled={!canUndo}>
          <Undo2 className="h-4 w-4" />
        </ToolBtn>

        <ToolBtn label="Copiar texto" onClick={onCopy}>
          {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
        </ToolBtn>

        <VoiceButton onText={onVoiceText} className="h-8 w-8 rounded-lg" />
      </div>
    </div>
  );
}
