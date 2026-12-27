import { memo, useEffect, useRef, type RefObject } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { forceLinting, linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { tags } from '@lezer/highlight';
import { validatePebl, type PeblDiagnostic } from '@pebl-web/engine/validator';

const peblStreamMode = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return 'comment';
    if (stream.match(/^"[^"]*"/)) return 'string';
    if (stream.match(/^[0-9]*\.[0-9]+/) || stream.match(/^[0-9]+/)) return 'number';
    if (stream.match(/^(<-|==|!=|<>|~=|<=|>=|<|>|\+|-|\*|\/|\^)/)) return 'operator';
    if (
      stream.match(
        /^(define|if|elseif|else|while|loop|return|break|and|or|not)\b/i,
      )
    ) {
      return 'keyword';
    }
    if (stream.match(/^:?[A-Z][A-Za-z0-9_]*/)) return 'variableName.function';
    if (stream.match(/^g[A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*/)) return 'variableName';
    if (stream.match(/^[a-fh-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*/)) return 'variableName.local';
    stream.next();
    return null;
  },
});

const peblHighlight = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--ink-muted)', fontStyle: 'italic' },
  { tag: tags.keyword, color: 'var(--accent)', fontWeight: '600' },
  { tag: tags.string, color: '#0f766e' },
  { tag: tags.number, color: '#b45309' },
  { tag: tags.variableName, color: '#9a3412' },
  { tag: tags.function(tags.variableName), color: 'var(--ink)' },
  { tag: tags.local(tags.variableName), color: 'var(--ink)' },
  { tag: tags.operator, color: 'var(--ink-muted)' },
]);

function diagnosticsEqual(a: PeblDiagnostic[], b: PeblDiagnostic[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.severity !== y.severity ||
      x.line !== y.line ||
      x.column !== y.column ||
      x.code !== y.code ||
      x.message !== y.message
    ) {
      return false;
    }
  }
  return true;
}

export interface PeblCodeEditorHandle {
  getValue: () => string;
  setValue: (next: string) => void;
}

interface PeblCodeEditorProps {
  initialValue: string;
  docVersion: number;
  knownFunctions?: string[];
  onDiagnostics?: (diags: PeblDiagnostic[]) => void;
  onFirstEdit?: () => void;
  editorRef?: RefObject<PeblCodeEditorHandle | null>;
}

export const PeblCodeEditor = memo(function PeblCodeEditor({
  initialValue,
  docVersion,
  knownFunctions,
  onDiagnostics,
  onFirstEdit,
  editorRef,
}: PeblCodeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const knownRef = useRef<string[] | undefined>(knownFunctions);
  const onDiagRef = useRef(onDiagnostics);
  const onFirstEditRef = useRef(onFirstEdit);
  const lastDiagsRef = useRef<PeblDiagnostic[]>([]);
  const latestInitialRef = useRef(initialValue);
  const mountedVersionRef = useRef(docVersion);
  const hasEditedRef = useRef(false);
  const notifiedEditRef = useRef(false);

  knownRef.current = knownFunctions;
  onDiagRef.current = onDiagnostics;
  onFirstEditRef.current = onFirstEdit;
  latestInitialRef.current = initialValue;

  useEffect(() => {
    if (!containerRef.current) return;

    const peblLinter = linter(
      (view) => {
        if (hasEditedRef.current && !notifiedEditRef.current) {
          notifiedEditRef.current = true;
          onFirstEditRef.current?.();
        }
        const src = view.state.doc.toString();
        const result = validatePebl(src, {
          file: 'studio.pbl',
          knownFunctions: knownRef.current,
        });
        if (!diagnosticsEqual(lastDiagsRef.current, result.diagnostics)) {
          lastDiagsRef.current = result.diagnostics;
          onDiagRef.current?.(result.diagnostics);
        }
        const cmDiags: Diagnostic[] = [];
        for (const d of result.diagnostics) {
          const lineNum = Math.max(1, Math.min(view.state.doc.lines, d.line || 1));
          const line = view.state.doc.line(lineNum);
          const colOffset = Math.max(0, Math.min(line.length, (d.column || 1) - 1));
          const from = line.from + colOffset;
          const to = Math.min(line.to, Math.max(from + 1, line.from + colOffset + 6));
          cmDiags.push({
            from,
            to,
            severity: d.severity,
            message: d.message,
          });
        }
        return cmDiags;
      },
      { delay: 320 },
    );

    const state = EditorState.create({
      doc: latestInitialRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        lintGutter(),
        peblLinter,
        peblStreamMode,
        syntaxHighlighting(peblHighlight),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            hasEditedRef.current = true;
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    viewRef.current = view;

    if (editorRef) {
      editorRef.current = {
        getValue: () => viewRef.current?.state.doc.toString() ?? latestInitialRef.current,
        setValue: (next: string) => {
          const v = viewRef.current;
          if (!v) return;
          v.dispatch({
            changes: { from: 0, to: v.state.doc.length, insert: next },
          });
        },
      };
    }

    return () => {
      if (editorRef) editorRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
  }, [editorRef]);

  // Sync external template/task loads into editor without materializing old doc string
  useEffect(() => {
    if (docVersion === mountedVersionRef.current) return;
    mountedVersionRef.current = docVersion;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: initialValue },
    });
  }, [docVersion, initialValue]);

  // Re-run linter once knownFunctions finishes loading lazily
  useEffect(() => {
    if (!knownFunctions || !viewRef.current) return;
    forceLinting(viewRef.current);
  }, [knownFunctions]);

  return <div ref={containerRef} className="h-full w-full overflow-hidden" />;
});
