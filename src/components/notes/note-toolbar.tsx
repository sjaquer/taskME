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
  Loader2,
  Quote,
  RemoveFormatting,
  Sparkles,
  Type,
  Undo2,
} from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { VoiceButton } from '@/components/forms/voice-button';
import { NOTE_AI_LABELS, type NoteAiMode } from '@/services/ai-note-service';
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
  onAiAction: (mode: NoteAiMode) => void;
  aiLoading: boolean;
  hasSelection: boolean;
  copied: boolean;
}

const CASE_OPTIONS: Array<{ mode: TextCaseMode; label: string }> = [
  { mode: 'sentence', label: 'Tipo oración' },
  { mode: 'title', label: 'Tipo Título' },
  { mode: 'upper', label: 'MAYÚSCULAS' },
  { mode: 'lower', label: 'minúsculas' },
];

const AI_MODES: NoteAiMode[] = ['improve', 'structure', 'summarize', 'concise'];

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
          : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
        'disabled:pointer-events-none disabled:opacity-35',
        className
      )}
    >
      {children}
    </button>
  );
}

/** Barra de herramientas de formato, limpieza de texto, dictado y mejora de redacción con IA. */
export function NoteToolbar({
  onWrap,
  onPrefix,
  onCleanSpacing,
  onCaseChange,
  onCopy,
  onUndo,
  canUndo,
  onVoiceText,
  onAiAction,
  aiLoading,
  hasSelection,
  copied,
}: NoteToolbarProps) {
  const [caseOpen, setCaseOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  return (
    <div
      role="toolbar"
      aria-label="Herramientas de texto y redacción"
      className="flex items-center gap-1 overflow-x-auto scrollbar-hide border-b border-border/50 bg-card/60 px-3 py-1.5 backdrop-blur-md"
    >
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

      <div className="mx-1 h-4 w-px shrink-0 bg-border/60" />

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

      <div className="mx-1 h-4 w-px shrink-0 bg-border/60" />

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
            className="flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <Type className="h-4 w-4" />
            <span className="hidden sm:inline">Aa</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-44 p-1.5">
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

      <div className="mx-1 h-4 w-px shrink-0 bg-border/60" />

      <Popover open={aiOpen} onOpenChange={setAiOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={aiLoading}
            onMouseDown={(e) => e.preventDefault()}
            className={cn(
              'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50'
            )}
          >
            {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>Redacción IA</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-56 p-1.5">
          <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            {hasSelection ? 'Mejorar texto seleccionado' : 'Mejorar toda la nota'}
          </p>
          {AI_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => {
                setAiOpen(false);
                onAiAction(mode);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium hover:bg-muted/60"
            >
              <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>{NOTE_AI_LABELS[mode]}</span>
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
