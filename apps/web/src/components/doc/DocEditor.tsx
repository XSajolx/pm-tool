/**
 * Block editor for documents (TipTap). Owns the slash menu, the selection
 * toolbar and debounced autosave; the page around it owns title, settings and
 * the side panel.
 */
import { useEffect, useRef, useState } from "react";
import { BubbleMenu, EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Code from "@tiptap/extension-code";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import TextStyle from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import TextAlign from "@tiptap/extension-text-align";
import type { DocSettings } from "../../lib/api.js";
import { Callout, CodeBlockWithCopy, Toggle, ToggleContent, ToggleSummary } from "./extensions.js";
import { SlashMenu, filterSlashItems, readSlashState, runSlashItem, type SlashState } from "./SlashMenu.js";
import { QuickAdd } from "../QuickAdd.js";
import { SnippetBlock } from "./SnippetBlock.js";
import { FileBlock, ImageBlock } from "./MediaBlocks.js";
import { ListEmbed, TaskEmbed } from "./EmbedBlocks.js";
import { Mention, MentionMenu, insertMention, readMentionState, useMentionItems, type MentionState } from "./Mention.js";
import { CommentMark } from "./CommentMark.js";
import { api } from "../../lib/api.js";

export interface DocEditorProps {
  docId: string;
  /** Row 64: the doc title, quoted when a selection becomes a task. */
  title?: string;
  /** TipTap JSON, or null for docs that only have plain `body` text. */
  content: Record<string, unknown> | null;
  body: string;
  settings: DocSettings;
  onSave: (patch: { content: Record<string, unknown>; body: string }) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Row 16: the selection toolbar's "Comment" - the page opens its composer with this quote. */
  onComment?: (sel: { from: number; to: number; quote: string }) => void;
  /** Rows 10/64: a workspace guest. The API refuses their writes, so the editor does not offer the
   *  actions that only write (task / snippet from a selection, table structure). */
  guest?: boolean;
  /** Row 23: a teammate saved while we had unsaved edits. Hold autosave (timer and blur) until the
   *  person picks "Keep mine" (hold released: the edit is saved) or "Load their version" (discarded). */
  holdSave?: boolean;
}

/** The block set a doc can contain — shared with read-only renderers (share page, row 65). */
export function docExtensions(opts: { placeholder?: boolean } = {}) {
  return [
    StarterKit.configure({ codeBlock: false, code: false, heading: { levels: [1, 2, 3] } }),
    // Row 4: stock inline code excludes every other mark, so <> stripped B/I/U/S and blocked H. Let them stack.
    Code.extend({ excludes: "" }),
    CodeBlockWithCopy,
    Underline,
    Highlight,
    Link.configure({ openOnClick: !opts.placeholder, autolink: true, defaultProtocol: "https" }),
    ...(opts.placeholder
      ? [
          Placeholder.configure({
            placeholder: ({ node }) => {
              if (node.type.name === "heading") return "Heading";
              if (node.type.name === "toggleSummary") return "Toggle title";
              return "Type '/' for blocks, or just start writing…";
            },
            includeChildren: true,
          }),
        ]
      : []),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: Boolean(opts.placeholder) }),
    TableRow,
    TableHeader,
    TableCell,
    TextStyle,
    Color,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    Callout,
    Toggle,
    ToggleSummary,
    ToggleContent,
    SnippetBlock,
    ImageBlock,
    FileBlock,
    TaskEmbed,
    ListEmbed,
    Mention,
    CommentMark,
  ];
}

/** Row 13: upload one file for a doc and insert it as an image or a file block. */
export async function uploadIntoDoc(editor: Editor, docId: string, file: File, at?: number) {
  const uploaded = await api.uploadFile(file, { documentId: docId });
  const isImage = uploaded.mimeType.startsWith("image/");
  const node = isImage
    ? { type: "imageBlock", attrs: { src: uploaded.url, alt: null, fileId: uploaded.id, width: null } }
    : { type: "fileBlock", attrs: { url: uploaded.url, name: uploaded.filename, size: uploaded.sizeBytes, mime: uploaded.mimeType, fileId: uploaded.id } };
  if (typeof at === "number") editor.chain().focus().insertContentAt(at, node).run();
  else editor.chain().focus().insertContent(node).run();
}

/** Legacy plain-text docs become one paragraph per line. */
export function bodyToContent(body: string): Record<string, unknown> {
  const lines = body.split(/\r?\n/);
  return {
    type: "doc",
    content: lines.map((line) => (line ? { type: "paragraph", content: [{ type: "text", text: line }] } : { type: "paragraph" })),
  };
}

const SAVE_DELAY_MS = 800;

export function DocEditor({ docId, title, content, body, settings, onSave, onDirtyChange, onComment, guest = false, holdSave = false }: DocEditorProps) {
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [taskFrom, setTaskFrom] = useState<string | null>(null);
  const slashRef = useRef<SlashState | null>(null);
  // Row 15: "@" mentions - same state machine as "/" blocks.
  const [mention, setMention] = useState<MentionState | null>(null);
  const mentionRef = useRef<MentionState | null>(null);
  // The key handler reads these refs, so they change with the state, not at the next render: a key
  // pressed before React re-renders (Enter then ArrowDown) must not see a menu that is already closed.
  const setSlashNow = (next: SlashState | null) => {
    slashRef.current = next;
    setSlash(next);
  };
  const setMentionNow = (next: MentionState | null) => {
    mentionRef.current = next;
    setMention(next);
  };
  const mentionItems = useMentionItems(mention?.query ?? "");
  const mentionItemsRef = useRef(mentionItems);
  mentionItemsRef.current = mentionItems;
  const pickRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Row 13: slash items can't open a picker themselves (no DOM access), so they ask via an event.
    const onPick = (e: Event) => {
      const kind = (e as CustomEvent<{ kind: "image" | "file" }>).detail?.kind;
      if (!pickRef.current) return;
      pickRef.current.accept = kind === "image" ? "image/*" : "";
      pickRef.current.click();
    };
    window.addEventListener("pm-doc-pick-file", onPick);
    // Row 16: the comments panel asks the editor to mark / unmark text.
    const onMark = (e: Event) => {
      const d = (e as CustomEvent<{ from: number; to: number; commentId: string }>).detail;
      editorRef.current?.chain().setTextSelection({ from: d.from, to: d.to }).setCommentMark(d.commentId).run();
    };
    const onUnmark = (e: Event) => {
      const d = (e as CustomEvent<{ commentId: string }>).detail;
      editorRef.current?.chain().unsetCommentMark(d.commentId).run();
    };
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest?.("[data-comment-id]") as HTMLElement | null;
      if (el?.dataset.commentId) window.dispatchEvent(new CustomEvent("pm-doc-comment-focus", { detail: { commentId: el.dataset.commentId } }));
    };
    // Row 23: a teammate saved. If nothing is pending here, swap the content in place (caret stays where it was when possible).
    const onRemote = (e: Event) => {
      const d = (e as CustomEvent<{ docId: string; content: Record<string, unknown> | null; body: string }>).detail;
      const ed = editorRef.current;
      if (!ed || d.docId !== docId || dirtyRef.current) return;
      const { from } = ed.state.selection;
      ed.commands.setContent(d.content ?? bodyToContent(d.body), false);
      try {
        ed.commands.setTextSelection(Math.min(from, ed.state.doc.content.size));
      } catch { /* selection out of range after a big change */ }
    };
    // Row 23: "Load their version" - drop the pending edit so nothing (blur, unmount) saves it.
    const onDiscard = (e: Event) => {
      if ((e as CustomEvent<{ docId: string }>).detail?.docId !== docId) return;
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
      dirtyRef.current = false;
    };
    window.addEventListener("pm-doc-remote-content", onRemote);
    window.addEventListener("pm-doc-discard-edits", onDiscard);
    window.addEventListener("pm-doc-comment-mark", onMark);
    window.addEventListener("pm-doc-comment-unmark", onUnmark);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("pm-doc-pick-file", onPick);
      window.removeEventListener("pm-doc-remote-content", onRemote);
      window.removeEventListener("pm-doc-discard-edits", onDiscard);
      window.removeEventListener("pm-doc-comment-mark", onMark);
      window.removeEventListener("pm-doc-comment-unmark", onUnmark);
      document.removeEventListener("click", onClick);
    };
  }, []);
  const saveTimer = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const holdRef = useRef(holdSave);
  holdRef.current = holdSave;

  /** `force`: the editor is going away (unmount), so save even while held - unless the edit was discarded. */
  const flush = (editor: Editor, force = false) => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    if (!dirtyRef.current || (holdRef.current && !force)) return;
    dirtyRef.current = false;
    onDirtyChange?.(false);
    onSaveRef.current({ content: editor.getJSON() as Record<string, unknown>, body: editor.getText({ blockSeparator: "\n" }) });
  };

  const editor = useEditor(
    {
      extensions: docExtensions({ placeholder: true }),
      content: content ?? (body ? bodyToContent(body) : undefined),
      editorProps: {
        attributes: { class: "doc-prose", spellcheck: "true" },
        // Row 13: paste a screenshot or drop files straight into the page.
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length || !editorRef.current) return false;
          event.preventDefault();
          for (const f of files) void uploadIntoDoc(editorRef.current, docId, f);
          return true;
        },
        handleDrop: (view, event) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (!files.length || !editorRef.current) return false;
          event.preventDefault();
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          for (const f of files) void uploadIntoDoc(editorRef.current, docId, f, pos);
          return true;
        },
        handleKeyDown: (_view, event) => {
          // Row 15: the mention popup owns the arrow / enter keys while open.
          const m = mentionRef.current;
          if (m) {
            const items = mentionItemsRef.current;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (items.length) setMentionNow({ ...m, index: (m.index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length });
              return true;
            }
            if ((event.key === "Enter" || event.key === "Tab") && items[m.index]) {
              event.preventDefault();
              insertMention(editorRef.current!, m, items[m.index]!);
              setMentionNow(null);
              return true;
            }
            if (event.key === "Escape") {
              setMentionNow(null);
              return true;
            }
          }
          const state = slashRef.current;
          if (!state) return false;
          const items = filterSlashItems(state.query);
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!items.length) return true;
            const delta = event.key === "ArrowDown" ? 1 : -1;
            setSlashNow({ ...state, index: (state.index + delta + items.length) % items.length });
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const item = items[state.index];
            if (!item) return false;
            event.preventDefault();
            runSlashItem(editorRef.current!, state, item);
            setSlashNow(null);
            return true;
          }
          if (event.key === "Escape") {
            setSlashNow(null);
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor }) => {
        dirtyRef.current = true;
        onDirtyChange?.(true);
        if (saveTimer.current) window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => flush(editor), SAVE_DELAY_MS);
        setSlashNow(readSlashState(editor, slashRef.current));
        setMentionNow(readMentionState(editor, mentionRef.current, mentionItemsRef.current.length));
      },
      onSelectionUpdate: ({ editor }) => {
        setSlashNow(readSlashState(editor, slashRef.current));
        setMentionNow(readMentionState(editor, mentionRef.current, mentionItemsRef.current.length));
      },
      onBlur: ({ editor }) => {
        // Save immediately on blur so nothing is lost when the user navigates away.
        flush(editor);
      },
    },
    [docId],
  );
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // Flush pending edits when the editor unmounts (route change, doc switch).
  useEffect(() => {
    return () => {
      if (editorRef.current) flush(editorRef.current, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  // Row 23: "Keep mine" releases the hold - save the edit that was waiting.
  useEffect(() => {
    if (!holdSave && editorRef.current && dirtyRef.current) flush(editorRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdSave]);

  if (!editor) return null;

  const font = settings.font ?? "sans";
  const size = settings.fontSize ?? "md";

  return (
    <div className={`doc-editor doc-font-${font} doc-size-${size}`}>
      <BubbleMenu editor={editor} tippyOptions={{ duration: 100, maxWidth: "none" }} shouldShow={({ editor, from, to }) => from !== to && !editor.isActive("codeBlock")}>
        <SelectionToolbar
          editor={editor}
          onComment={onComment ? () => {
            const { from, to } = editor.state.selection;
            onComment({ from, to, quote: editor.state.doc.textBetween(from, to, "\n").trim().slice(0, 500) });
          } : undefined}
          onSaveSnippet={guest ? undefined : async () => {
            const name = window.prompt("Name this snippet (e.g. Payment terms)");
            if (!name?.trim()) return;
            const { from, to } = editor.state.selection;
            const slice = editor.state.selection.content();
            const blocks = slice.content.toJSON() as Record<string, unknown>[];
            const body = editor.state.doc.textBetween(from, to, "\n");
            const snippet = await api.createSnippet({ name: name.trim(), content: { type: "doc", content: blocks }, body });
            editor.chain().focus().deleteRange({ from, to }).insertContentAt(from, { type: "snippetBlock", attrs: { snippetId: snippet.id } }).run();
          }}
          onMakeTask={guest ? undefined : () => {
            const { from, to } = editor.state.selection;
            const text = editor.state.doc.textBetween(from, to, "\n").trim();
            if (text) setTaskFrom(text);
          }}
        />
      </BubbleMenu>
      {!guest && (
        <BubbleMenu
          editor={editor}
          pluginKey="tableMenu"
          tippyOptions={{ duration: 100, placement: "top-start", maxWidth: "none" }}
          shouldShow={({ editor }) => editor.isActive("table")}
        >
          <TableToolbar editor={editor} />
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
      {/* Row 13: the slash menu's Image / File items open this picker */}
      <input
        ref={pickRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (editorRef.current) for (const f of files) void uploadIntoDoc(editorRef.current, docId, f);
        }}
      />
      {mention && !slash && (
        <MentionMenu
          state={mention}
          items={mentionItems}
          onHover={(index) => setMentionNow({ ...mention, index })}
          onPick={(item) => {
            insertMention(editor, mention, item);
            setMentionNow(null);
          }}
        />
      )}
      {slash && (
        <SlashMenu
          state={slash}
          onHover={(index) => setSlashNow({ ...slash, index })}
          onPick={(item) => {
            runSlashItem(editor, slash, item);
            setSlashNow(null);
          }}
        />
      )}
      {/* Row 64: kept last. The BubbleMenus' elements are moved out of this div by tippy, so React must
          never insert a node "before" one of them (that threw insertBefore and crashed the page). */}
      {taskFrom && (
        <QuickAdd
          open
          onClose={() => setTaskFrom(null)}
          initialText={taskFrom.split("\n")[0]!.slice(0, 140)}
          docSource={{ docId, title: title ?? "Untitled", selection: taskFrom }}
          onCreated={() => setTaskFrom(null)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Floating toolbar shown on text selection
 * ------------------------------------------------------------------ */
const TEXT_COLORS = ["#0f172a", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#2563eb", "#7c3aed", "#db2777"];

/** A bare address ("dotbox.kr/brief") becomes https://…; anything with a scheme, or a relative / anchor link, is left as typed. */
function withDefaultProtocol(href: string) {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || /^[/#?]/.test(href)) return href;
  return `https://${href}`;
}

function SelectionToolbar({ editor, onMakeTask, onSaveSnippet, onComment }: { editor: Editor; onMakeTask?: () => void; onSaveSnippet?: () => void; onComment?: () => void }) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");

  const blockValue = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : "p";

  // Row 4: "dotbox.kr/brief" gets https:// (setLink refuses a scheme-less host/path); the value is
  // passed in so Remove does not re-apply the stale input value.
  const applyLink = (value = linkValue) => {
    const href = withDefaultProtocol(value.trim());
    if (href) editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    else editor.chain().focus().extendMarkRange("link").unsetLink().run();
    setLinkOpen(false);
  };

  if (linkOpen) {
    return (
      <div className="bubble-bar">
        <input
          autoFocus
          value={linkValue}
          onChange={(e) => setLinkValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              applyLink();
            }
            if (e.key === "Escape") setLinkOpen(false);
          }}
          placeholder="Paste a link…"
          className="w-56 rounded border border-border px-2 py-1 text-xs outline-none focus:border-indigo-400"
        />
        <button type="button" className="bubble-btn" onMouseDown={(e) => { e.preventDefault(); applyLink(); }}>Apply</button>
        <button type="button" className="bubble-btn" onMouseDown={(e) => { e.preventDefault(); setLinkValue(""); applyLink(""); }}>Remove</button>
      </div>
    );
  }

  const Btn = ({ active, label, title, onClick, className = "" }: { active?: boolean; label: React.ReactNode; title: string; onClick: () => void; className?: string }) => (
    <button
      type="button"
      title={title}
      className={`bubble-btn ${active ? "bubble-btn-active" : ""} ${className}`}
      onMouseDown={(e) => {
        e.preventDefault();
        onClick();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="bubble-bar">
      <select
        value={blockValue}
        title="Text style"
        onMouseDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "p") editor.chain().focus().setParagraph().run();
          else editor.chain().focus().setHeading({ level: Number(v.slice(1)) as 1 | 2 | 3 }).run();
        }}
        className="bubble-select"
      >
        <option value="p">Text</option>
        <option value="h1">Heading 1</option>
        <option value="h2">Heading 2</option>
        <option value="h3">Heading 3</option>
      </select>
      <span className="bubble-sep" />
      <Btn active={editor.isActive("bold")} label={<b>B</b>} title="Bold (Ctrl+B)" onClick={() => editor.chain().focus().toggleBold().run()} />
      <Btn active={editor.isActive("italic")} label={<i>I</i>} title="Italic (Ctrl+I)" onClick={() => editor.chain().focus().toggleItalic().run()} />
      <Btn active={editor.isActive("underline")} label={<u>U</u>} title="Underline (Ctrl+U)" onClick={() => editor.chain().focus().toggleUnderline().run()} />
      <Btn active={editor.isActive("strike")} label={<s>S</s>} title="Strikethrough" onClick={() => editor.chain().focus().toggleStrike().run()} />
      <Btn active={editor.isActive("code")} label={<code>{"<>"}</code>} title="Inline code" onClick={() => editor.chain().focus().toggleCode().run()} />
      <Btn active={editor.isActive("highlight")} label={<span className="rounded bg-yellow-200 px-1">H</span>} title="Highlight" onClick={() => editor.chain().focus().toggleHighlight().run()} />
      <Btn
        active={editor.isActive("link")}
        label="🔗"
        title="Link"
        onClick={() => {
          setLinkValue((editor.getAttributes("link").href as string | undefined) ?? "");
          setLinkOpen(true);
        }}
      />
      <span className="bubble-sep" />
      <div className="flex items-center gap-0.5" title="Text colour">
        {TEXT_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`bubble-swatch ${editor.isActive("textStyle", { color: c }) ? "ring-2 ring-indigo-400" : ""}`}
            style={{ background: c }}
            onMouseDown={(e) => {
              e.preventDefault();
              if (c === TEXT_COLORS[0]) editor.chain().focus().unsetColor().run();
              else editor.chain().focus().setColor(c).run();
            }}
          />
        ))}
      </div>
      <span className="bubble-sep" />
      <Btn active={editor.isActive({ textAlign: "left" })} label="⇤" title="Align left" onClick={() => editor.chain().focus().setTextAlign("left").run()} />
      <Btn active={editor.isActive({ textAlign: "center" })} label="↔" title="Align centre" onClick={() => editor.chain().focus().setTextAlign("center").run()} />
      <Btn active={editor.isActive({ textAlign: "right" })} label="⇥" title="Align right" onClick={() => editor.chain().focus().setTextAlign("right").run()} />
      {onMakeTask && (
        <>
          <span className="bubble-sep" />
          <Btn label="✓ Task" title="Turn this selection into a task (row 64)" onClick={onMakeTask} className="font-medium text-emerald-700" />
        </>
      )}
      {onSaveSnippet && <Btn label="⟲ Snippet" title="Save this selection as a reusable snippet (row 66)" onClick={onSaveSnippet} />}
      {onComment && <Btn label="💬 Comment" title="Leave a comment on this text (row 16)" onClick={onComment} className="font-medium text-amber-700" />}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Table controls, shown while the caret is inside a table
 * ------------------------------------------------------------------ */
function TableToolbar({ editor }: { editor: Editor }) {
  const B = ({ label, title, onClick, danger }: { label: string; title: string; onClick: () => void; danger?: boolean }) => (
    <button
      type="button"
      title={title}
      className={`bubble-btn ${danger ? "text-red-600" : ""}`}
      onMouseDown={(e) => {
        e.preventDefault();
        onClick();
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="bubble-bar">
      <B label="+ Row" title="Add row below" onClick={() => editor.chain().focus().addRowAfter().run()} />
      <B label="+ Col" title="Add column after" onClick={() => editor.chain().focus().addColumnAfter().run()} />
      <B label="− Row" title="Delete row" onClick={() => editor.chain().focus().deleteRow().run()} />
      <B label="− Col" title="Delete column" onClick={() => editor.chain().focus().deleteColumn().run()} />
      <span className="bubble-sep" />
      <B label="Header row" title="Toggle header row" onClick={() => editor.chain().focus().toggleHeaderRow().run()} />
      <B label="Merge" title="Merge or split cells" onClick={() => editor.chain().focus().mergeOrSplit().run()} />
      <span className="bubble-sep" />
      <B label="Delete table" title="Delete table" danger onClick={() => editor.chain().focus().deleteTable().run()} />
    </div>
  );
}
