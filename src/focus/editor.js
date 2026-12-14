// The markdown editor — TipTap (vanilla core, no React) with a floating
// format toolbar that appears over a text selection. Shared by the focused
// view (editing an existing note) and the Add panel (composing a new one).
import { Editor, Extension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import OrderedList from '@tiptap/extension-ordered-list';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Image from '@tiptap/extension-image';
// Re-exported from @tiptap/pm rather than prosemirror-commands directly, so
// these operate on the exact same prosemirror-state/model instances the
// editor already uses internally.
import { wrapIn, lift } from '@tiptap/pm/commands';
import { marked } from 'marked';
import TurndownService from 'turndown';
import { state } from '../data/state.js';
import { setButtonIcon } from '../ui/util.js';

// Markdown written the common way: "# Heading", "- item", ``` code blocks.
const turndownService = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
  emDelimiter: '*',
});

// Checklist items TipTap writes (<li data-type="taskItem" data-checked>) go
// back to markdown as "- [ ]" / "- [x]" rather than plain bullets.
turndownService.addRule('taskItem', {
  filter: (node) => node.nodeName === 'LI' && node.getAttribute('data-type') === 'taskItem',
  replacement: (content, node) => {
    const checked = node.getAttribute('data-checked') === 'true';
    return `- [${checked ? 'x' : ' '}] ${content.trim().replace(/\n+/g, ' ')}\n`;
  },
});

// Plain list items as "- item" / "1. item" — Turndown's default pads the
// marker with spaces and leaves a blank line from TipTap's <p> inside each <li>.
// (Added after the task-item rule, so checklists still match that one first.)
turndownService.addRule('listItem', {
  filter: 'li',
  replacement: (content, node, options) => {
    const text = content.replace(/^\n+/, '').replace(/\n+$/, '').replace(/\n\s*\n/g, '\n').replace(/\n/g, '\n  ');
    const parent = node.parentNode;
    let marker = `${options.bulletListMarker} `;
    if (parent.nodeName === 'OL') {
      const start = Number(parent.getAttribute('start') || 1);
      marker = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
    }
    return `${marker}${text}\n`;
  },
});

// marked writes a checklist as a plain <ul> whose items start with a
// checkbox <input>; TipTap only recognises its own task-list markup, so
// those lists are rewritten into it (otherwise they open as bullets).
function toTipTapTaskLists(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'); // inert: nothing loads or runs
  for (const list of doc.querySelectorAll('ul')) {
    const items = [...list.children].filter((child) => child.tagName === 'LI');
    const isChecklist = items.length > 0
      && items.every((item) => item.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'));
    if (!isChecklist) continue;
    list.setAttribute('data-type', 'taskList');
    for (const item of items) {
      const box = item.querySelector('input[type="checkbox"]');
      item.setAttribute('data-type', 'taskItem');
      item.setAttribute('data-checked', box.checked || box.hasAttribute('checked') ? 'true' : 'false');
      box.remove();
    }
  }
  return doc.body.innerHTML;
}

export function markdownToHtml(markdown) {
  return toTipTapTaskLists(marked.parse(markdown || ''));
}

// TipTap holds HTML; files store markdown.
export function editorToMarkdown(editor) {
  return turndownService.turndown(editor.getHTML());
}

// Blockquote has no built-in Tab-to-indent, unlike list items. Tab inside a
// blockquote nests it one level deeper, Shift-Tab lifts it back out.
const BlockquoteNesting = Extension.create({
  name: 'blockquoteNesting',
  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (!this.editor.isActive('blockquote')) return false;
        const { state: editorState, dispatch } = this.editor.view;
        return wrapIn(editorState.schema.nodes.blockquote)(editorState, dispatch);
      },
      'Shift-Tab': () => {
        if (!this.editor.isActive('blockquote')) return false;
        const { state: editorState, dispatch } = this.editor.view;
        return lift(editorState, dispatch);
      },
    };
  },
});

// Covers most of markdownguide.org's Basic + Extended syntax. Intentionally
// left out: footnotes, heading IDs, definition lists, emoji shortcodes.

// StarterKit's OrderedList doesn't support a numbering style (number vs
// letter), so it's disabled in StarterKit.configure() and replaced with this.
const StyledOrderedList = OrderedList.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      listStyleType: {
        default: 'decimal',
        parseHTML: (element) => element.style.listStyleType || 'decimal',
        renderHTML: (attributes) => ({ style: `list-style-type: ${attributes.listStyleType}` }),
      },
    };
  },
});

const HEADING_OPTIONS = [
  { tag: 'p', label: 'Text', level: null },
  { tag: 'h1', label: 'Heading 1', level: 1 },
  { tag: 'h2', label: 'Heading 2', level: 2 },
  { tag: 'h3', label: 'Heading 3', level: 3 },
  { tag: 'h4', label: 'Heading 4', level: 4 },
];

// Generic "button that opens a small menu" used by the Text, List, and Link
// controls. `onOpen` runs each time the menu opens.
function createDropdown(buttonLabel, { onOpen } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'format-toolbar__dropdown-wrap';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'format-toolbar__dropdown-button';
  button.textContent = buttonLabel;

  const menu = document.createElement('div');
  menu.className = 'format-toolbar__dropdown-menu';
  menu.hidden = true;

  button.addEventListener('mousedown', (event) => {
    event.preventDefault(); // keep the editor's text selection alive
    event.stopPropagation();
    const opening = menu.hidden;
    menu.hidden = !menu.hidden;
    if (opening && onOpen) onOpen();
  });

  wrap.appendChild(button);
  wrap.appendChild(menu);
  return { wrap, button, menu };
}

// Which list kind the selection is in — used both to highlight the active
// option and to decide whether re-picking it should clear the list.
function getActiveListKind(editor) {
  if (editor.isActive('taskList')) return 'task';
  if (editor.isActive('bulletList')) return 'bullet';
  if (editor.isActive('orderedList')) {
    return editor.getAttributes('orderedList').listStyleType === 'lower-alpha' ? 'letter' : 'number';
  }
  return null;
}

function clearListType(editor, kind) {
  if (kind === 'task') editor.chain().focus().toggleTaskList().run();
  else if (kind === 'bullet') editor.chain().focus().toggleBulletList().run();
  else editor.chain().focus().toggleOrderedList().run(); // number or letter
}

// Switching list styles lifts out of whichever one is active before wrapping
// in the other — separate commands, so each step is its own undo entry.
function setListType(editor, kind) {
  if (editor.isActive('taskList') && kind !== 'task') editor.chain().focus().toggleTaskList().run();
  if (editor.isActive('bulletList') && kind !== 'bullet') editor.chain().focus().toggleBulletList().run();
  if (editor.isActive('orderedList') && kind !== 'number' && kind !== 'letter') editor.chain().focus().toggleOrderedList().run();

  if (kind === 'bullet' && !editor.isActive('bulletList')) editor.chain().focus().toggleBulletList().run();
  if (kind === 'task' && !editor.isActive('taskList')) editor.chain().focus().toggleTaskList().run();
  if ((kind === 'number' || kind === 'letter') && !editor.isActive('orderedList')) editor.chain().focus().toggleOrderedList().run();
  if (kind === 'number' || kind === 'letter') {
    editor.chain().focus().updateAttributes('orderedList', {
      listStyleType: kind === 'letter' ? 'lower-alpha' : 'decimal',
    }).run();
  }
}

function createFormatToolbar(editor, excludeFileId) {
  const toolbar = document.createElement('div');
  toolbar.className = 'format-toolbar';
  toolbar.hidden = true;

  const closeOtherDropdowns = (openWrap) => {
    toolbar.querySelectorAll('.format-toolbar__dropdown-menu').forEach((menu) => {
      if (!menu.closest('.format-toolbar__dropdown-wrap').isSameNode(openWrap)) menu.hidden = true;
    });
  };

  function addDivider() {
    const divider = document.createElement('div');
    divider.className = 'format-toolbar__divider';
    toolbar.appendChild(divider);
  }

  function addToggleButton({ id, label, title, command }) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.dataset.action = id;
    button.addEventListener('mousedown', (event) => {
      event.preventDefault(); // keep the text selection alive
      command();
    });
    toolbar.appendChild(button);
    return button;
  }

  // --- Text / heading dropdown (Text, H1-H4) ---
  const headingDropdown = createDropdown('Text');
  headingDropdown.wrap.classList.add('format-toolbar__heading-wrap');
  headingDropdown.button.classList.add('format-toolbar__heading-button');
  headingDropdown.button.addEventListener('mousedown', () => closeOtherDropdowns(headingDropdown.wrap));
  HEADING_OPTIONS.forEach(({ tag, label, level }) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = label;
    option.dataset.tag = tag;
    option.addEventListener('mousedown', (event) => {
      event.preventDefault();
      if (level === null) editor.chain().focus().setParagraph().run();
      else editor.chain().focus().toggleHeading({ level }).run();
      headingDropdown.menu.hidden = true;
    });
    headingDropdown.menu.appendChild(option);
  });
  toolbar.appendChild(headingDropdown.wrap);

  addDivider();

  // --- Inline marks ---
  addToggleButton({ id: 'bold', label: 'B', title: 'Bold', command: () => editor.chain().focus().toggleBold().run() });
  addToggleButton({ id: 'italic', label: 'I', title: 'Italic', command: () => editor.chain().focus().toggleItalic().run() });
  addToggleButton({ id: 'underline', label: 'U', title: 'Underline', command: () => editor.chain().focus().toggleUnderline().run() });
  addToggleButton({ id: 'strike', label: 'S', title: 'Strikethrough', command: () => editor.chain().focus().toggleStrike().run() });
  addToggleButton({ id: 'highlight', label: 'H', title: 'Highlight', command: () => editor.chain().focus().toggleHighlight().run() });
  addToggleButton({ id: 'subscript', label: 'x₂', title: 'Subscript', command: () => editor.chain().focus().toggleSubscript().run() });
  addToggleButton({ id: 'superscript', label: 'x²', title: 'Superscript', command: () => editor.chain().focus().toggleSuperscript().run() });

  addDivider();

  // --- List-style dropdown (bullet • / number 1. / letter a. / task ☑) ---
  const listDropdown = createDropdown('•');
  listDropdown.wrap.classList.add('format-toolbar__list-wrap');
  listDropdown.button.classList.add('format-toolbar__list-button');
  listDropdown.button.addEventListener('mousedown', () => closeOtherDropdowns(listDropdown.wrap));
  [
    { kind: 'bullet', label: '•  Bullet' },
    { kind: 'number', label: '1. Number' },
    { kind: 'letter', label: 'a. Letter' },
    { kind: 'task', label: '☑  Checklist' },
  ].forEach(({ kind, label }) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = label;
    option.dataset.kind = kind;
    option.addEventListener('mousedown', (event) => {
      event.preventDefault();
      // Re-picking the already-active kind clears it instead of reapplying it.
      if (getActiveListKind(editor) === kind) clearListType(editor, kind);
      else setListType(editor, kind);
      listDropdown.menu.hidden = true;
    });
    listDropdown.menu.appendChild(option);
  });
  toolbar.appendChild(listDropdown.wrap);

  addDivider();

  addToggleButton({ id: 'blockquote', label: '"', title: 'Blockquote', command: () => editor.chain().focus().toggleBlockquote().run() });

  addDivider();

  addToggleButton({ id: 'code', label: '</>', title: 'Inline code', command: () => editor.chain().focus().toggleCode().run() });
  addToggleButton({ id: 'codeBlock', label: '```', title: 'Code block', command: () => editor.chain().focus().toggleCodeBlock().run() });

  addDivider();

  // --- Link dropdown, Notion-style: one search/paste field with a live
  // results list below it (a "link to this URL" row plus matching workspace files). ---
  const linkDropdown = createDropdown('🔗', {
    onOpen: () => {
      urlInput.value = editor.isActive('link') ? editor.getAttributes('link').href : '';
      renderLinkResults();
      urlInput.focus();
    },
  });
  linkDropdown.wrap.classList.add('format-toolbar__link-wrap');
  linkDropdown.button.dataset.action = 'link';
  setButtonIcon(linkDropdown.button, 'link');
  linkDropdown.menu.classList.add('format-toolbar__link-menu');
  linkDropdown.button.addEventListener('mousedown', () => closeOtherDropdowns(linkDropdown.wrap));

  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.placeholder = 'Paste a link, or search files…';
  urlInput.className = 'format-toolbar__link-input';
  linkDropdown.menu.appendChild(urlInput);

  const results = document.createElement('div');
  results.className = 'format-toolbar__link-results';
  linkDropdown.menu.appendChild(results);

  function addResultRow(label, onPick) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'format-toolbar__link-file-row';
    row.textContent = label;
    row.addEventListener('mousedown', (event) => {
      event.preventDefault();
      onPick();
      linkDropdown.menu.hidden = true;
    });
    results.appendChild(row);
    return row;
  }

  function renderLinkResults() {
    results.innerHTML = '';
    const query = urlInput.value.trim();

    if (!query && editor.isActive('link')) {
      addResultRow('Remove link', () => editor.chain().focus().unsetLink().run());
    }
    if (query) {
      addResultRow(`Link to "${query}"`, () => editor.chain().focus().setLink({ href: query }).run());
    }

    state.workspace.files
      .filter((other) => other.id !== excludeFileId)
      .filter((other) => !query || other.filename.toLowerCase().includes(query.toLowerCase()))
      .slice(0, 20)
      .forEach((otherFile) => {
        addResultRow(otherFile.filename, () => {
          editor.chain().focus().setLink({ href: `habitat://file/${encodeURIComponent(otherFile.id)}` }).run();
        });
      });
  }

  // The URL field is a real text input — unlike every other toolbar control,
  // it must NOT get preventDefault on mousedown, or it could never focus.
  urlInput.addEventListener('input', renderLinkResults);
  urlInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const firstResult = results.querySelector('button');
    if (firstResult) firstResult.dispatchEvent(new MouseEvent('mousedown'));
  });

  toolbar.appendChild(linkDropdown.wrap);

  addDivider();

  // --- Image: single URL field, Enter inserts (same pattern as Link) ---
  const imageDropdown = createDropdown('', {
    onOpen: () => { imageInput.value = ''; imageInput.focus(); },
  });
  setButtonIcon(imageDropdown.button, 'image');
  imageDropdown.button.setAttribute('aria-label', 'Insert image');
  imageDropdown.button.dataset.action = 'image';
  imageDropdown.menu.classList.add('format-toolbar__link-menu');
  imageDropdown.button.addEventListener('mousedown', () => closeOtherDropdowns(imageDropdown.wrap));

  const imageInput = document.createElement('input');
  imageInput.type = 'text';
  imageInput.placeholder = 'Image URL';
  imageInput.className = 'format-toolbar__link-input';
  imageDropdown.menu.appendChild(imageInput);
  imageInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const url = imageInput.value.trim();
    if (url) editor.chain().focus().setImage({ src: url }).run();
    imageDropdown.menu.hidden = true;
  });
  toolbar.appendChild(imageDropdown.wrap);

  const onDocumentMousedown = (event) => {
    toolbar.querySelectorAll('.format-toolbar__dropdown-wrap').forEach((wrap) => {
      if (!wrap.contains(event.target)) wrap.querySelector('.format-toolbar__dropdown-menu').hidden = true;
    });
  };
  document.addEventListener('mousedown', onDocumentMousedown);
  editor.on('destroy', () => document.removeEventListener('mousedown', onDocumentMousedown));

  return toolbar;
}

// Repositions the toolbar over the current selection and highlights active
// buttons, driven by TipTap's own state. The toolbar lives in document.body
// with `position: fixed`, so it's never clipped by a scrolling container.
function syncToolbar(editor, toolbar) {
  const { selection } = editor.state;
  if (selection.empty) {
    toolbar.hidden = true;
    return;
  }

  const from = editor.view.coordsAtPos(selection.from);
  const to = editor.view.coordsAtPos(selection.to);
  toolbar.hidden = false;
  toolbar.style.left = `${Math.min(from.left, to.left)}px`;
  toolbar.style.top = `${Math.max(8, Math.min(from.top, to.top) - 44)}px`;

  const headingButton = toolbar.querySelector('.format-toolbar__heading-button');
  const activeHeading = HEADING_OPTIONS.find((h) => h.level && editor.isActive('heading', { level: h.level }));
  headingButton.textContent = activeHeading ? activeHeading.tag.toUpperCase() : 'Text';
  toolbar.querySelectorAll('.format-toolbar__heading-wrap .format-toolbar__dropdown-menu button').forEach((option) => {
    option.classList.toggle('is-active', option.dataset.tag === (activeHeading ? activeHeading.tag : 'p'));
  });

  ['bold', 'italic', 'underline', 'strike', 'highlight', 'subscript', 'superscript', 'blockquote', 'code', 'codeBlock', 'link']
    .forEach((action) => {
      const button = toolbar.querySelector(`[data-action="${action}"]`);
      if (button) button.classList.toggle('is-active', editor.isActive(action));
    });

  const activeListKind = getActiveListKind(editor);
  const listButton = toolbar.querySelector('.format-toolbar__list-button');
  if (listButton) listButton.textContent = { bullet: '•', number: '1.', letter: 'a.', task: '☑' }[activeListKind] || '•';
  toolbar.querySelectorAll('.format-toolbar__list-wrap .format-toolbar__dropdown-menu button').forEach((option) => {
    option.classList.toggle('is-active', option.dataset.kind === activeListKind);
  });
}

// `excludeFileId` keeps the Link dropdown from offering to link a file to
// itself; omit it when composing a new note.
export function createTipTapEditor(initialContentHTML, { excludeFileId } = {}) {
  const host = document.createElement('div');
  host.className = 'markdown-content';

  const editor = new Editor({
    element: host,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4] }, orderedList: false }),
      StyledOrderedList,
      Link.configure({ openOnClick: false, autolink: true }),
      Underline,
      Highlight,
      Subscript,
      Superscript,
      TaskList,
      TaskItem.configure({ nested: true }),
      Image,
      BlockquoteNesting,
    ],
    content: initialContentHTML,
  });

  // Appended to document.body, not `host` — see the note on syncToolbar.
  const toolbar = createFormatToolbar(editor, excludeFileId);
  document.body.appendChild(toolbar);
  editor.on('destroy', () => toolbar.remove());

  editor.on('selectionUpdate', () => syncToolbar(editor, toolbar));
  editor.on('transaction', () => syncToolbar(editor, toolbar));
  // Clicking outside the editor blurs it without changing TipTap's selection,
  // so hide the toolbar on blur — unless focus moved into the toolbar's own
  // URL input. Deferred one tick so document.activeElement has updated.
  editor.on('blur', () => {
    setTimeout(() => {
      if (!toolbar.contains(document.activeElement)) toolbar.hidden = true;
    }, 0);
  });

  return { host, editor };
}
