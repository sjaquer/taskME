'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  Maximize2,
  Minimize2,
  Pencil,
  Pin,
  PinOff,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Field, SubmitButton, fieldInputClassName } from '@/components/forms/form-fields';
import { AttachmentField } from '@/components/attachments/attachment-field';
import { AttachmentGallery } from '@/components/attachments/attachment-gallery';
import { AutoTextarea } from '@/components/notes/auto-textarea';
import { NoteReader, type ReadingScale } from '@/components/notes/note-reader';
import { NoteToolbar } from '@/components/notes/note-toolbar';
import { useBackDismiss } from '@/hooks/use-back-dismiss';
import { toast } from '@/hooks/use-toast';
import { NOTE_AI_LABELS, rewriteNoteWithAi, type NoteAiMode } from '@/services/ai-note-service';
import type { AttachmentDraft } from '@/services/attachment-service';
import {
  applyLinePrefix,
  applyWrapFormat,
  cleanNoteSpacing,
  convertTextCase,
  getNoteStats,
  toggleChecklistLine,
  type LinePrefixMode,
  type TextCaseMode,
} from '@/lib/note-text';
import { noteSchema } from '@/lib/schemas';
import { getTimestampMillis } from '@/lib/tasks';
import { cn } from '@/lib/utils';
import type { Note, NoteCategory } from '@/types/task';

export const NOTE_CATEGORIES: NoteCategory[] = ['Clases', 'Tareas', 'Grupos', 'Trabajo', 'Tickets', 'Otro'];
const READING_SCALE_KEY = 'taskme:note-reading-scale';
const READING_SCALES: ReadingScale[] = ['compact', 'comfortable', 'large'];
const MAX_CONTENT_CHARS = 5000;

export interface NoteDraft {
  title: string;
  content: string;
  category: NoteCategory;
  attachments: AttachmentDraft[];
}

interface AiPreviewState {
  mode: NoteAiMode;
  suggestion: string;
  rangeStart: number;
  rangeEnd: number;
}

interface NoteWorkspaceProps {
  open: boolean;
  mode: 'read' | 'edit';
  note: Note | null;
  form: NoteDraft;
  setForm: React.Dispatch<React.SetStateAction<NoteDraft>>;
  isSaving: boolean;
  user: User;
  onModeChange: (mode: 'read' | 'edit') => void;
  onClose: () => void;
  onSave: () => Promise<boolean>;
  onTogglePin: (note: Note) => void;
  onDelete: (noteId: string) => void;
  onQuickUpdateContent: (note: Note, nextContent: string) => void;
}

function formatUpdatedAt(updatedAt: unknown): string | null {
  const ms = getTimestampMillis(updatedAt);
  if (!ms) return null;
  return new Intl.DateTimeFormat('es-ES', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function NoteWorkspace({
  open,
  mode,
  note,
  form,
  setForm,
  isSaving,
  user,
  onModeChange,
  onClose,
  onSave,
  onTogglePin,
  onDelete,
  onQuickUpdateContent,
}: NoteWorkspaceProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [focusMode, setFocusMode] = useState(false);
  const [readingScale, setReadingScale] = useState<ReadingScale>('comfortable');
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [hasSelection, setHasSelection] = useState(false);
  const [copied, setCopied] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiPreview, setAiPreview] = useState<AiPreviewState | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // Cargar preferencia de tamaño de lectura
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(READING_SCALE_KEY) as ReadingScale | null;
      if (saved && READING_SCALES.includes(saved)) setReadingScale(saved);
    } catch {
      // ignore storage errors
    }
  }, []);

  // Resetear estado transitorio al abrir o cambiar de nota
  useEffect(() => {
    if (!open) {
      setFocusMode(false);
      setUndoStack([]);
      setAiPreview(null);
      setConfirmDiscard(false);
    }
  }, [open, note?.id]);

  const isEditingExisting = Boolean(note);
  const isDirty = useMemo(() => {
    if (mode !== 'edit') return false;
    if (!note) {
      return Boolean(form.title.trim() || form.content.trim() || form.attachments.length > 0);
    }
    const origAttIds = (note.attachments ?? []).map((a) => a.id).join(',');
    const curAttIds = form.attachments.map((a) => a.id).join(',');
    return (
      form.title !== note.title ||
      form.content !== note.content ||
      form.category !== note.category ||
      origAttIds !== curAttIds
    );
  }, [mode, note, form]);

  const handleRequestClose = useCallback(() => {
    if (focusMode) {
      setFocusMode(false);
      return;
    }
    if (mode === 'edit' && isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onClose();
  }, [focusMode, mode, isDirty, confirmDiscard, onClose]);

  useBackDismiss(open, () => {
    setConfirmDiscard(false);
    setFocusMode(false);
    onClose();
  });

  // Atajos de teclado: Ctrl/Cmd+S para guardar, Esc para salir de foco/cerrar
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && mode === 'edit') {
        event.preventDefault();
        void onSave();
      } else if (event.key === 'Escape') {
        if (aiPreview) {
          setAiPreview(null);
        } else if (focusMode) {
          setFocusMode(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, mode, focusMode, aiPreview, onSave]);

  if (!open) return null;

  const currentContent = mode === 'read' && note ? note.content : form.content;
  const currentTitle = mode === 'read' && note ? note.title : form.title;
  const stats = getNoteStats(currentContent);
  const updatedLabel = note ? formatUpdatedAt(note.updatedAt) : null;

  const pushUndo = (previous: string) => {
    setUndoStack((prev) => [...prev.slice(-14), previous]);
  };

  const restoreSelection = (start: number, end: number) => {
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(start, end);
      setHasSelection(end > start);
    });
  };

  const handleWrap = (before: string, after = before, placeholder = 'texto') => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? form.content.length;
    const end = el?.selectionEnd ?? form.content.length;
    pushUndo(form.content);
    const res = applyWrapFormat(form.content, start, end, before, after, placeholder);
    setForm((prev) => ({ ...prev, content: res.text }));
    restoreSelection(res.selectionStart, res.selectionEnd);
  };

  const handlePrefix = (prefixMode: LinePrefixMode) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? form.content.length;
    const end = el?.selectionEnd ?? form.content.length;
    pushUndo(form.content);
    const res = applyLinePrefix(form.content, start, end, prefixMode);
    setForm((prev) => ({ ...prev, content: res.text }));
    restoreSelection(res.selectionStart, res.selectionEnd);
  };

  const handleCleanSpacing = () => {
    const cleaned = cleanNoteSpacing(form.content);
    if (cleaned === form.content) {
      toast({ title: 'El texto ya está limpio' });
      return;
    }
    pushUndo(form.content);
    setForm((prev) => ({ ...prev, content: cleaned }));
    toast({ variant: 'success', title: 'Espacios y saltos limpiados' });
  };

  const handleCaseChange = (caseMode: TextCaseMode) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? 0;
    pushUndo(form.content);
    if (end > start) {
      const transformed = convertTextCase(form.content.slice(start, end), caseMode);
      const nextText = form.content.slice(0, start) + transformed + form.content.slice(end);
      setForm((prev) => ({ ...prev, content: nextText }));
      restoreSelection(start, start + transformed.length);
    } else {
      setForm((prev) => ({ ...prev, content: convertTextCase(prev.content, caseMode) }));
    }
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setForm((prev) => ({ ...prev, content: previous }));
  };

  const handleCopy = async (textToCopy: string) => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast({ variant: 'success', title: 'Texto copiado' });
    } catch {
      toast({ variant: 'destructive', title: 'No se pudo copiar' });
    }
  };

  const handleAiAction = async (aiMode: NoteAiMode) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? 0;
    const useSelection = end > start;
    const targetText = useSelection ? form.content.slice(start, end) : form.content;

    if (targetText.trim().length < 3) {
      toast({ variant: 'warning', title: 'Escribe un poco más', description: 'Se necesitan al menos 3 caracteres para usar la IA.' });
      return;
    }

    setAiLoading(true);
    try {
      const suggestion = await rewriteNoteWithAi(user, targetText, aiMode);
      setAiPreview({
        mode: aiMode,
        suggestion,
        rangeStart: useSelection ? start : 0,
        rangeEnd: useSelection ? end : form.content.length,
      });
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Error con IA',
        description: error instanceof Error ? error.message : 'No se pudo mejorar el texto.',
      });
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiPreview = () => {
    if (!aiPreview) return;
    pushUndo(form.content);
    const nextText =
      form.content.slice(0, aiPreview.rangeStart) +
      aiPreview.suggestion +
      form.content.slice(aiPreview.rangeEnd);
    if (nextText.length > MAX_CONTENT_CHARS) {
      toast({
        variant: 'warning',
        title: 'Límite de caracteres',
        description: `Se recortó a ${MAX_CONTENT_CHARS} caracteres para poder guardarla.`,
      });
    }
    setForm((prev) => ({ ...prev, content: nextText.slice(0, MAX_CONTENT_CHARS) }));
    setAiPreview(null);
    toast({ variant: 'success', title: 'Texto aplicado', description: 'Puedes revertirlo con Deshacer si quieres.' });
  };

  const cycleReadingScale = (delta: 1 | -1) => {
    const idx = READING_SCALES.indexOf(readingScale);
    const next = READING_SCALES[Math.max(0, Math.min(READING_SCALES.length - 1, idx + delta))];
    setReadingScale(next);
    try {
      window.localStorage.setItem(READING_SCALE_KEY, next);
    } catch {
      // ignore
    }
  };

  const switchToEdit = () => {
    if (note) {
      setForm({
        title: note.title,
        content: note.content,
        category: note.category,
        attachments: note.attachments ?? [],
      });
    }
    setConfirmDiscard(false);
    onModeChange('edit');
  };

  const charsWarning =
    stats.chars >= 4950
      ? 'text-red-400 font-semibold'
      : stats.chars >= 4500
        ? 'text-amber-400'
        : 'text-muted-foreground';

  const canSaveQuick = noteSchema.safeParse({
    title: form.title,
    content: form.content,
    category: form.category,
  }).success;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'read' ? currentTitle || 'Lectura de nota' : isEditingExisting ? 'Editar Nota' : 'Nueva Nota'}
      className="fixed inset-0 z-50 flex flex-col bg-background overscroll-contain pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
    >
      {/* Barra superior adaptativa */}
      <header
        className={cn(
          'flex items-center justify-between gap-2 border-b border-border/50 bg-background/90 px-3 sm:px-6 py-2.5 backdrop-blur-xl transition-opacity',
          focusMode && mode === 'read' && 'border-transparent bg-background/70'
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label={focusMode ? 'Salir del modo foco' : 'Volver a notas'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>

          {mode === 'edit' ? (
            <h3 className="truncate text-sm sm:text-base font-black uppercase tracking-tight text-foreground">
              {isEditingExisting ? 'Editar Nota' : 'Nueva Nota'}
            </h3>
          ) : (
            !focusMode &&
            note && (
              <span className="truncate rounded-full border border-border bg-muted/30 px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
                {note.category}
              </span>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {mode === 'read' && (
            <>
              <div className="flex items-center rounded-xl border border-border/70 bg-muted/20 p-0.5">
                <button
                  type="button"
                  onClick={() => cycleReadingScale(-1)}
                  disabled={readingScale === 'compact'}
                  aria-label="Reducir tamaño de texto"
                  title="Reducir letra"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => cycleReadingScale(1)}
                  disabled={readingScale === 'large'}
                  aria-label="Aumentar tamaño de texto"
                  title="Agrandar letra"
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-xs font-bold text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                  A+
                </button>
              </div>

              <button
                type="button"
                onClick={() => setFocusMode((v) => !v)}
                aria-pressed={focusMode}
                aria-label={focusMode ? 'Salir del modo foco' : 'Activar modo foco'}
                title={focusMode ? 'Salir del modo foco' : 'Modo foco'}
                className={cn(
                  'flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors',
                  focusMode
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                )}
              >
                {focusMode ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                <span className="hidden sm:inline">{focusMode ? 'Salir foco' : 'Modo foco'}</span>
              </button>

              {!focusMode && note && (
                <>
                  <button
                    type="button"
                    onClick={() => handleCopy(`${note.title}\n\n${note.content}`)}
                    aria-label="Copiar nota"
                    title="Copiar nota"
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                  >
                    {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onTogglePin(note)}
                    aria-label={note.pinned ? `Desfijar "${note.title}"` : `Fijar "${note.title}"`}
                    title={note.pinned ? 'Desfijar' : 'Fijar'}
                    className={cn(
                      'flex h-9 w-9 items-center justify-center rounded-xl hover:bg-muted/40',
                      note.pinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {note.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onDelete(note.id);
                      onClose();
                    }}
                    aria-label={`Eliminar "${note.title}"`}
                    title="Eliminar"
                    className="flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted/40 hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={switchToEdit}
                    className="ml-1 h-9 gap-1.5 rounded-xl px-3 text-xs font-bold"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Editar
                  </Button>
                </>
              )}
            </>
          )}

          {mode === 'edit' && (
            <>
              <button
                type="button"
                onClick={() => setFocusMode((v) => !v)}
                aria-pressed={focusMode}
                aria-label={focusMode ? 'Mostrar opciones completas' : 'Modo foco al escribir'}
                title={focusMode ? 'Vista normal' : 'Modo foco al escribir'}
                className={cn(
                  'flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors',
                  focusMode
                    ? 'bg-primary/15 text-primary'
                    : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                )}
              >
                {focusMode ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                <span className="hidden sm:inline">Foco</span>
              </button>

              {isEditingExisting && !isDirty && (
                <button
                  type="button"
                  onClick={() => onModeChange('read')}
                  aria-label="Cambiar a modo lectura"
                  className="flex h-9 items-center gap-1.5 rounded-xl border border-border px-2.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Leer</span>
                </button>
              )}

              {canSaveQuick && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => void onSave()}
                  aria-label="Guardar rápido"
                  title="Guardar (Ctrl+S)"
                  className="flex h-9 items-center gap-1.5 rounded-xl bg-primary/15 px-3 text-xs font-bold text-primary hover:bg-primary/25 disabled:opacity-40"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Guardar</span>
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {/* Confirmación de cambios sin guardar */}
      {confirmDiscard && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs">
          <span className="font-medium text-foreground">Tienes cambios sin guardar en esta nota.</span>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)} className="h-8 rounded-lg text-xs">
              Seguir editando
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setConfirmDiscard(false);
                onClose();
              }}
              className="h-8 rounded-lg border-red-500/40 text-xs text-red-400 hover:bg-red-500/10"
            >
              Descartar
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={async () => {
                const ok = await onSave();
                if (ok) setConfirmDiscard(false);
              }}
              className="h-8 rounded-lg text-xs font-bold"
            >
              Guardar
            </Button>
          </div>
        </div>
      )}

      {/* Barra de herramientas de texto en modo edición */}
      {mode === 'edit' && (
        <NoteToolbar
          onWrap={handleWrap}
          onPrefix={handlePrefix}
          onCleanSpacing={handleCleanSpacing}
          onCaseChange={handleCaseChange}
          onCopy={() => void handleCopy(form.content)}
          onUndo={handleUndo}
          canUndo={undoStack.length > 0}
          onVoiceText={(spoken) => {
            pushUndo(form.content);
            setForm((prev) => ({ ...prev, content: prev.content ? `${prev.content} ${spoken}` : spoken }));
          }}
          onAiAction={(aiMode) => void handleAiAction(aiMode)}
          aiLoading={aiLoading}
          hasSelection={hasSelection}
          copied={copied}
        />
      )}

      {/* Área principal desplazable y adaptativa */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 sm:py-10">
        {mode === 'read' && note ? (
          <article className={cn('mx-auto w-full space-y-6', focusMode ? 'max-w-2xl py-2 sm:py-6' : 'max-w-2xl')}>
            <div className="space-y-2">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight text-foreground break-words">
                {note.title}
              </h1>
              {!focusMode && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {updatedLabel && <span>Editada: {updatedLabel}</span>}
                  <span>· {stats.words} {stats.words === 1 ? 'palabra' : 'palabras'}</span>
                  {stats.readingMinutes > 0 && <span>· {stats.readingMinutes} min lectura</span>}
                  {stats.checklistTotal > 0 && (
                    <span>· {stats.checklistDone}/{stats.checklistTotal} tareas</span>
                  )}
                </div>
              )}
            </div>

            <div
              onDoubleClick={switchToEdit}
              className="rounded-2xl transition-colors"
              title={focusMode ? undefined : 'Doble clic para editar'}
            >
              <NoteReader
                content={note.content}
                scale={readingScale}
                onToggleChecklist={(lineIdx) => {
                  const nextContent = toggleChecklistLine(note.content, lineIdx);
                  if (nextContent !== note.content) {
                    onQuickUpdateContent(note, nextContent);
                  }
                }}
              />
            </div>

            {!focusMode && note.attachments && note.attachments.length > 0 && (
              <div className="pt-4 border-t border-border/40 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">Imágenes adjuntas</p>
                <AttachmentGallery attachments={note.attachments} />
              </div>
            )}

            {!focusMode && (
              <div className="pt-4 flex items-center justify-between border-t border-border/40 text-xs text-muted-foreground">
                <span>Tip: haz doble clic en el texto o toca Editar para modificar.</span>
                <button
                  type="button"
                  onClick={switchToEdit}
                  className="font-semibold text-primary hover:underline"
                >
                  Editar nota
                </button>
              </div>
            )}
          </article>
        ) : (
          <div className="mx-auto w-full max-w-2xl space-y-5 pb-12">
            {/* Propuesta de IA antes de aplicar */}
            {aiPreview && (
              <div className="rounded-2xl border border-primary/35 bg-primary/5 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary">
                    <Sparkles className="h-3.5 w-3.5" />
                    {NOTE_AI_LABELS[aiPreview.mode]}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAiPreview(null)}
                    aria-label="Descartar propuesta de IA"
                    className="rounded-lg p-1 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <p className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border/60 bg-background/70 p-3 text-sm leading-relaxed text-foreground">
                  {aiPreview.suggestion}
                </p>
                <div className="flex items-center justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setAiPreview(null)} className="h-8 rounded-xl text-xs">
                    Descartar
                  </Button>
                  <Button type="button" size="sm" onClick={applyAiPreview} className="h-8 rounded-xl text-xs font-bold">
                    Aplicar cambio
                  </Button>
                </div>
              </div>
            )}

            <Field label="Título">
              <Input
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="Ej. Apuntes de la clase de hoy"
                className={cn(fieldInputClassName, 'h-12 text-base sm:text-lg font-bold')}
              />
            </Field>

            {!focusMode && (
              <Field label="Categoría">
                <Select value={form.category} onValueChange={(v) => setForm((prev) => ({ ...prev, category: v as NoteCategory }))}>
                  <SelectTrigger className={fieldInputClassName}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="border-border bg-card">
                    {NOTE_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {cat}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}

            <Field label="Contenido">
              <AutoTextarea
                ref={textareaRef}
                value={form.content}
                onChange={(e) => setForm((prev) => ({ ...prev, content: e.target.value }))}
                onSelect={(e) => {
                  const target = e.currentTarget;
                  setHasSelection(target.selectionEnd > target.selectionStart);
                }}
                placeholder="Escribe tu recordatorio o apunte..."
                className={cn(focusMode ? 'min-h-[55dvh] text-base sm:text-[17px] leading-[1.75]' : 'min-h-[38dvh]')}
              />
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
                <span>
                  {stats.words} {stats.words === 1 ? 'palabra' : 'palabras'}
                  {stats.readingMinutes > 0 && ` · ${stats.readingMinutes} min lectura`}
                  {stats.checklistTotal > 0 && ` · ${stats.checklistDone}/${stats.checklistTotal} casillas`}
                </span>
                <span className={charsWarning}>
                  {stats.chars} / {MAX_CONTENT_CHARS}
                </span>
              </div>
            </Field>

            {!focusMode && (
              <Field label="Imágenes">
                <AttachmentField
                  value={form.attachments}
                  onChange={(attachments) => setForm((prev) => ({ ...prev, attachments }))}
                />
              </Field>
            )}

            <SubmitButton onClick={() => void onSave()} isSaving={isSaving}>
              {isEditingExisting ? 'Guardar cambios' : 'Crear nota'}
            </SubmitButton>
          </div>
        )}
      </div>
    </div>
  );
}
