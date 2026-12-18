import { describe, expect, it } from 'vitest';
import {
  applyLinePrefix,
  applyWrapFormat,
  cleanNoteSpacing,
  convertTextCase,
  getNoteStats,
  parseInlineSegments,
  parseNoteBlocks,
  toggleChecklistLine,
} from './note-text';

describe('note-text herramientas de edición', () => {
  it('envuelve y desenvuelve formato inline', () => {
    const wrapped = applyWrapFormat('hola mundo', 5, 10, '**', '**');
    expect(wrapped.text).toBe('hola **mundo**');
    expect(wrapped.selectionStart).toBe(7);
    expect(wrapped.selectionEnd).toBe(12);

    const unwrapped = applyWrapFormat(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, '**', '**');
    expect(unwrapped.text).toBe('hola mundo');
  });

  it('aplica y alterna prefijos de línea sobre varias líneas', () => {
    const bulleted = applyLinePrefix('uno\ndos', 0, 7, 'bullet');
    expect(bulleted.text).toBe('- uno\n- dos');

    const numbered = applyLinePrefix(bulleted.text, 0, bulleted.text.length, 'numbered');
    expect(numbered.text).toBe('1. uno\n2. dos');

    const plain = applyLinePrefix(numbered.text, 0, numbered.text.length, 'numbered');
    expect(plain.text).toBe('uno\ndos');
  });

  it('limpia espacios repetidos y saltos excesivos', () => {
    expect(cleanNoteSpacing('  hola   mundo  \n\n\n\nsegunda   línea  ')).toBe('hola mundo\n\nsegunda línea');
  });

  it('convierte mayúsculas y minúsculas correctamente en español', () => {
    expect(convertTextCase('HOLA. que TAL?\n- segunda linea', 'sentence')).toBe('Hola. Que tal?\n- Segunda linea');
    expect(convertTextCase('apuntes de diseño', 'title')).toBe('Apuntes De Diseño');
    expect(convertTextCase('Hola', 'upper')).toBe('HOLA');
    expect(convertTextCase('HOLA', 'lower')).toBe('hola');
  });

  it('calcula estadísticas y alterna casillas de checklist', () => {
    const md = '- [ ] Llamar\n- [x] Enviar correo\nTexto normal';
    expect(getNoteStats(md)).toMatchObject({
      checklistTotal: 2,
      checklistDone: 1,
      lines: 3,
    });

    const toggled = toggleChecklistLine(md, 0);
    expect(toggled).toContain('- [x] Llamar');
    expect(toggleChecklistLine(toggled, 0)).toContain('- [ ] Llamar');
  });

  it('parsea bloques Markdown y enlaces sin HTML crudo', () => {
    const blocks = parseNoteBlocks('# Título\n\nTexto **fuerte** y https://example.com\n\n- [ ] Tarea\n> Cita');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'checklist', 'quote']);

    const segments = parseInlineSegments('Ver **dato** en [sitio](https://example.com)');
    expect(segments).toEqual([
      { type: 'text', text: 'Ver ' },
      { type: 'bold', text: 'dato' },
      { type: 'text', text: ' en ' },
      { type: 'link', label: 'sitio', href: 'https://example.com' },
    ]);
  });
});
