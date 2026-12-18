"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpen, ChevronDown, ChevronUp, Inbox, LayoutGrid, List, Pencil, Pin, PinOff, Search, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { NoteWorkspace, NOTE_CATEGORIES, type NoteDraft } from "@/components/notes/note-workspace";
import { AttachmentGallery } from "@/components/attachments/attachment-gallery";
import { useAppContextStore } from "@/lib/store";
import { useFirestore, useUser } from "@/firebase/provider";
import { useActiveContext, useNotes } from "@/firebase/user-data";
import { toast } from "@/hooks/use-toast";
import { haptic } from "@/lib/native-features";
import { cn } from "@/lib/utils";
import { noteSchema } from "@/lib/schemas";
import { getNoteStats } from "@/lib/note-text";
import { getTimestampMillis } from "@/lib/tasks";
import { createNote, newNoteId, updateNote, deleteNote } from "@/services/note-service";
import { scheduleAttachmentDeletion, syncAttachments, toAttachmentMeta } from "@/services/attachment-service";
import { restoreUserDocument } from "@/services/restore-service";
import { toastWithUndo } from "@/components/undo-toast";
import type { Note, NoteCategory } from "@/types/task";

const INITIAL_FORM: NoteDraft = { title: "", content: "", category: "Otro", attachments: [] };
const LAYOUT_KEY = "taskme:notes-layout";

function formatShortUpdated(updatedAt: unknown): string | null {
  const ms = getTimestampMillis(updatedAt);
  if (!ms) return null;
  const date = new Date(ms);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return `Hoy · ${new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" }).format(date)}`;
  }
  return new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" }).format(date);
}

export default function NotesPage() {
  const { context } = useAppContextStore();
  const activeContext = useActiveContext();
  const { user, isUserLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [form, setForm] = useState<NoteDraft>(INITIAL_FORM);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<"read" | "edit">("read");
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<NoteCategory | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [layout, setLayout] = useState<"list" | "grid">("list");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const { data: notes, isLoading } = useNotes(context);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LAYOUT_KEY);
      if (saved === "grid" || saved === "list") setLayout(saved);
    } catch {
      // ignore storage errors
    }
  }, []);

  const changeLayout = (next: "list" | "grid") => {
    setLayout(next);
    try {
      window.localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // ignore
    }
  };

  // Fijadas primero; luego la última editada arriba.
  const visibleNotes = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return notes
      .filter((note) => categoryFilter === "all" || note.category === categoryFilter)
      .filter((note) => !query || note.title.toLowerCase().includes(query) || note.content.toLowerCase().includes(query))
      .sort(
        (a, b) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
          getTimestampMillis(b.updatedAt) - getTimestampMillis(a.updatedAt)
      );
  }, [notes, categoryFilter, searchQuery]);

  const activeNote = useMemo(
    () => (activeNoteId ? notes.find((note) => note.id === activeNoteId) ?? null : null),
    [notes, activeNoteId]
  );

  const togglePin = (note: Note) => {
    if (!user) return;
    haptic();
    updateNote(firestore, user.uid, note.id, { pinned: !note.pinned });
  };

  const openCreateForm = useCallback(() => {
    setActiveNoteId(null);
    setForm(INITIAL_FORM);
    setWorkspaceMode("edit");
    setWorkspaceOpen(true);
  }, []);

  const openReadView = (note: Note) => {
    setActiveNoteId(note.id);
    setForm({ title: note.title, content: note.content, category: note.category, attachments: note.attachments ?? [] });
    setWorkspaceMode("read");
    setWorkspaceOpen(true);
  };

  const openEditForm = (note: Note) => {
    setActiveNoteId(note.id);
    setForm({ title: note.title, content: note.content, category: note.category, attachments: note.attachments ?? [] });
    setWorkspaceMode("edit");
    setWorkspaceOpen(true);
  };

  const closeWorkspace = useCallback(() => {
    setActiveNoteId(null);
    setForm(INITIAL_FORM);
    setWorkspaceOpen(false);
  }, []);

  const handleSave = async (): Promise<boolean> => {
    if (!user || !firestore) return false;

    const result = noteSchema.safeParse({ ...form, attachments: form.attachments.map(toAttachmentMeta) });
    if (!result.success) {
      toast({ variant: "destructive", title: "Error", description: result.error.errors[0].message });
      return false;
    }

    setIsSaving(true);
    try {
      const noteId = activeNote?.id ?? newNoteId(firestore, user.uid);
      syncAttachments(firestore, user.uid, { type: "note", id: noteId }, form.attachments, activeNote?.attachments).catch((error) => {
        console.error("Error al guardar imágenes:", error);
        toast({ variant: "destructive", title: "Error", description: "No se pudieron guardar las imágenes." });
      });
      if (activeNote) {
        updateNote(firestore, user.uid, activeNote.id, { ...result.data, attachments: result.data.attachments ?? [] });
        toast({ variant: "success", title: "Nota actualizada" });
        setWorkspaceMode("read");
      } else {
        createNote(firestore, user.uid, { ...result.data, context }, noteId);
        toast({ variant: "success", title: "Nota creada" });
        closeWorkspace();
      }
      return true;
    } finally {
      setIsSaving(false);
    }
  };

  const handleQuickUpdateContent = (note: Note, nextContent: string) => {
    if (!user || !firestore) return;
    haptic();
    updateNote(firestore, user.uid, note.id, { content: nextContent });
  };

  const handleDelete = (noteId: string) => {
    if (!user || !firestore) return;
    const deletedNote = notes.find((note) => note.id === noteId);
    haptic(25);
    deleteNote(firestore, user.uid, noteId);
    if (!deletedNote) {
      toast({ variant: "warning", title: "Nota eliminada" });
      return;
    }
    const cancelImageDeletion = scheduleAttachmentDeletion(firestore, user.uid, (deletedNote.attachments ?? []).map((a) => a.id));
    toastWithUndo({
      title: "Nota eliminada",
      description: deletedNote.title,
      onUndo: () => {
        cancelImageDeletion();
        restoreUserDocument(firestore, user.uid, "notes", deletedNote);
      },
    });
  };

  // Enlace directo (atajo "Nueva nota"): /notes?new=1
  useEffect(() => {
    if (!user || !new URLSearchParams(window.location.search).has("new")) return;
    openCreateForm();
    router.replace("/notes");
  }, [user, router, openCreateForm]);

  if (isUserLoading || !user) return null;

  return (
    <div className="flex flex-col gap-5 max-w-4xl mx-auto pb-12 w-full">
      <PageHeader
        title="Notas"
        summary={`${notes.length} ${notes.length === 1 ? "nota" : "notas"} en ${activeContext.name}`}
        actionLabel={workspaceOpen ? undefined : "Nueva"}
        onAction={openCreateForm}
      />

      <NoteWorkspace
        open={workspaceOpen}
        mode={workspaceMode}
        note={activeNote}
        form={form}
        setForm={setForm}
        isSaving={isSaving}
        user={user}
        onModeChange={setWorkspaceMode}
        onClose={closeWorkspace}
        onSave={handleSave}
        onTogglePin={togglePin}
        onDelete={handleDelete}
        onQuickUpdateContent={handleQuickUpdateContent}
      />

      <div inert={workspaceOpen} className="flex flex-col gap-5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Buscar en notas"
            aria-label="Buscar notas"
            className="h-10 w-full rounded-xl border border-border bg-transparent pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground/70 focus:border-primary/50"
          />
        </div>
        <div className="hidden sm:flex items-center rounded-xl border border-border p-0.5" role="group" aria-label="Diseño de notas">
          <button
            type="button"
            onClick={() => changeLayout("list")}
            aria-pressed={layout === "list"}
            aria-label="Vista en lista"
            title="Vista en lista"
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
              layout === "list" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <List className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => changeLayout("grid")}
            aria-pressed={layout === "grid"}
            aria-label="Vista en cuadrícula"
            title="Vista en cuadrícula"
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
              layout === "grid" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Filtro por categoría */}
      <div className="flex gap-1.5 overflow-x-auto scrollbar-hide" role="group" aria-label="Filtrar por categoría">
        {(["all", ...NOTE_CATEGORIES] as const).map((cat) => (
          <button
            key={cat}
            type="button"
            aria-pressed={categoryFilter === cat}
            onClick={() => setCategoryFilter(cat)}
            className={cn(
              "flex h-8 shrink-0 items-center rounded-full border px-3 text-xs font-medium transition-colors",
              categoryFilter === cat ? "border-primary/40 bg-primary/10 text-primary" : "border-border text-muted-foreground hover:text-foreground"
            )}
          >
            {cat === "all" ? "Todas" : cat}
          </button>
        ))}
      </div>

      {/* Lista / cuadrícula de notas */}
      {isLoading ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-2xl border border-border bg-muted/15" />)}
        </div>
      ) : visibleNotes.length === 0 ? (
        <div className="px-6 py-12 text-center">
          <Inbox className="mx-auto h-8 w-8 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">
            {searchQuery.trim() ? "Ninguna nota coincide con la búsqueda." : "No hay notas en esta categoría."}
          </p>
        </div>
      ) : (
        <div className={cn("gap-3", layout === "grid" ? "grid grid-cols-1 md:grid-cols-2" : "flex flex-col")}>
          {visibleNotes.map((note) => {
            const stats = getNoteStats(note.content);
            const updatedLabel = formatShortUpdated(note.updatedAt);
            const isLong = note.content.length > 260 || stats.lines > 6;
            const isExpanded = Boolean(expandedIds[note.id]);

            return (
              <article
                key={note.id}
                onClick={() => openReadView(note)}
                className={cn(
                  "group flex cursor-pointer flex-col justify-between rounded-2xl border border-border bg-card/40 p-4 transition-all hover:border-primary/35 hover:bg-card/70",
                  note.pinned && "border-primary/30 bg-primary/[0.03]"
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span className="rounded-md bg-muted/50 px-1.5 py-0.5 font-medium">{note.category}</span>
                        {note.pinned && (
                          <span className="font-semibold text-primary">Fijada</span>
                        )}
                        {updatedLabel && <span>· {updatedLabel}</span>}
                        {stats.checklistTotal > 0 && (
                          <span>· {stats.checklistDone}/{stats.checklistTotal} tareas</span>
                        )}
                      </div>
                      <h4 className="mt-1.5 text-base font-bold leading-snug text-foreground break-words">
                        {note.title}
                      </h4>
                    </div>

                    <div
                      className="flex shrink-0 items-center"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <IconAction
                        label={note.pinned ? `Desfijar "${note.title}"` : `Fijar "${note.title}"`}
                        onClick={() => togglePin(note)}
                        className={note.pinned ? "text-primary" : undefined}
                      >
                        {note.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                      </IconAction>
                      <IconAction label={`Editar "${note.title}"`} onClick={() => openEditForm(note)}>
                        <Pencil className="h-4 w-4" />
                      </IconAction>
                      <IconAction label={`Eliminar "${note.title}"`} onClick={() => handleDelete(note.id)} className="hover:text-red-400">
                        <Trash2 className="h-4 w-4" />
                      </IconAction>
                    </div>
                  </div>

                  <p
                    className={cn(
                      "mt-2.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground",
                      !isExpanded && "line-clamp-6"
                    )}
                  >
                    {note.content}
                  </p>

                  {note.attachments && note.attachments.length > 0 && (
                    <div onClick={(event) => event.stopPropagation()}>
                      <AttachmentGallery attachments={note.attachments} className="mt-3" />
                    </div>
                  )}
                </div>

                {(isLong || stats.words > 30) && (
                  <div
                    className="mt-3 flex items-center justify-between border-t border-border/40 pt-2.5 text-[11px] text-muted-foreground"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => openReadView(note)}
                      className="flex items-center gap-1 font-semibold text-primary hover:underline"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      Leer en modo foco
                    </button>
                    {isLong && (
                      <button
                        type="button"
                        onClick={() => setExpandedIds((prev) => ({ ...prev, [note.id]: !prev[note.id] }))}
                        className="flex items-center gap-1 hover:text-foreground"
                      >
                        {isExpanded ? (
                          <>
                            Contraer <ChevronUp className="h-3.5 w-3.5" />
                          </>
                        ) : (
                          <>
                            Ver todo aquí <ChevronDown className="h-3.5 w-3.5" />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}

function IconAction({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground",
        className
      )}
    >
      {children}
    </button>
  );
}
