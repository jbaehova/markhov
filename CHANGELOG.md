# Changelog

## 0.6.0 (2026-12-03)

Fixes from a review of the whole extension.

**Editor**

- Switching between Markhov and the text editor keeps the cursor and the line at the top of the view, both ways and across window reloads. Before, Markhov always opened at the top of the document.
- A read-only file opens in Markhov without editing, with a notice that says so. Before, each keystroke was undone without a word.
- Links written as `[text](<my file.md>)`, with the destination in angle brackets, open. So do reference links defined that way.
- Links in table cells keep their URL when it contains `_` or `*`.
- A link to a heading in another file, such as `other.md#setup`, scrolls to that heading.
- Heading links follow GitHub and the PDF: a repeated heading is `#setup-1`, and a heading with a link in it counts only the link text.
- Cmd+I (Ctrl+I) on bold italic text removes the italic and keeps the bold, and on bold text adds italic. Before, it broke the bold.
- Images loaded over plain http show up instead of a broken image.
- Cmd+Shift+M (Ctrl+Shift+M) and the title bar button only apply to files ending in .md or .markdown, the ones Markhov opens. In other Markdown files the shortcut toggles the Problems panel again, and Markhov: Toggle Editor explains why it cannot open them.

**Files and agents**

- When an outside change and your unsaved edits change the same line, Markhov keeps both as before and now tells you which lines to check.
- A file put back to an older version from outside, as git checkout does, is merged in. Before, it could pass for one of your own saves and be ignored.
- With one file open in two Markhov editors, typing in either waits while an outside change is merged in.
- If another tab becomes active in the instant Markhov reverts the document to take in an outside change, a document reverted by mistake gets its unsaved text back.
- After an extension restart, only tabs that were open before it are reconnected, and remote windows get more time, so a tab that is just slow to load is no longer reopened.
- Long sessions use less memory.

**PDF export**

- An existing PDF is only replaced once the new one is ready. Before, it was deleted first and lost if the export failed.
- Raw HTML in the document can no longer load frames, objects or scripts, or send the page elsewhere, while it is printed.
- Images whose path starts with `/` are found in the workspace folder, as in the editor.
- The PDF title comes from the first level 1 heading, never from a `#` comment in a code block.
- Japanese and Chinese documents are marked with their language and printed in a Japanese or Chinese font. A `lang` field in the front matter sets the language too.
- Browser detection also looks in ~/Applications, on PATH and in /opt on Linux, and finds Vivaldi. `markhov.pdf.chromePath` accepts a macOS .app, and a wrong path now says so.
- Open in Browser works with a browser that is not inside a macOS .app.
- Export works as root in containers, where Chrome needs its sandbox off.
- Temporary files live in a private folder that is always removed.

**Security**

- `markhov.pdf.chromePath` is read from user settings only, so a workspace cannot point PDF export at another program. Markhov now declares its support for Restricted Mode.
- Links with schemes other than http, https, mailto and file ask before they open, and `command:` links never open.
- Windows paths such as `C:\notes\a.md` in links open as files.

## 0.5.0 (2026-10-27)

Markhov and the file stay in step, also while an agent edits it.

- After VS Code restarts its extensions, for example when Markhov or another extension updates, open Markhov tabs reconnect on their own. Before, they kept showing the old text until the tab was closed and opened again: edits made outside the editor, such as an agent's, never showed up, and typing in the tab was not saved.
- A tab with unsaved changes at that moment reconnects as soon as they are saved. Until then, editing in it pauses with a notice, so nothing is typed that would be lost.
- When the file changes on disk while the document has unsaved edits, as when an agent writes in the second before auto save, the change is merged in and the unsaved edits are kept. Before, VS Code ignored the change and the next save failed because the file was newer. If Markhov does not have focus at that moment, VS Code still asks on save, and Overwrite keeps both sides.
- An outside edit in several places updates just those places, so the cursor and the rest of the page stay where they are.
- Saving right after typing waits for the last keystrokes to reach the file.

## 0.4.0 (2026-10-27)

PDFs look like the editor.

- Every blank line in the document is a line of space in the PDF, as in the editor, instead of collapsing into one paragraph gap.
- Headings, quotes, rules, lists and code blocks in the PDF use the editor's sizes and spacing.
- The PDF follows the editor's font size, line height and font settings.
- Right after Markhov updates, a setting from the right-click menu that VS Code does not know yet asks to reload the window instead of failing with an error.

## 0.3.0 (2026-10-27)

Settings are a right-click away.

- Right-click in the editor to change how the page looks or how PDFs are exported. Each setting opens a submenu with a check mark next to the current value. Export to PDF is in the same menu.
- The text column width comes in five steps from Very Narrow to Very Wide. Medium is the old default width. `markhov.width` replaces `markhov.maxWidth`.
- Block quotes use the body text color instead of gray, in the editor and in PDFs.
- Headings have a little more room below them.
- Typing `- ` or `1. ` right under a paragraph shows the bullet at once, instead of turning the paragraph into a heading until the first letter.
- Enter at the end of a list item starts the next item right below it, also in lists with blank lines between items.
- Backspace on an empty item with nested items moves them out one level, so they no longer turn into a code block.
- Shift+Tab in a paragraph that sits inside a list item moves the paragraph out one level, so text indented into a list by accident can be taken back out. Tab there no longer moves the whole item.
- Cmd+K (Ctrl+K) no longer inserts a link, so VS Code shortcuts that start with Cmd+K work inside Markhov.

## 0.2.0 (2026-10-27)

List editing works the way it does in Notion, Bear or Typora.

- Tab and Shift+Tab indent from anywhere in an item and on several selected items, always to the column Markdown needs, with children moving along. Cmd+] and Cmd+[ (Ctrl on Windows and Linux) do the same.
- Numbered lists renumber themselves when items are nested, unnested or removed.
- Shift+Tab, and Enter on an empty nested item, bring the item back into its parent's list, so a bullet under `1.` comes back as `2.`.
- Typing `- ` or `1. ` on an empty item switches its kind instead of nesting a second marker on the same line; `[] ` makes it a task.
- An empty bullet under a numbered item (or a number under a bullet) no longer turns the text above it into a heading.
- Enter on an empty top-level item leaves the list with a blank line, so the next paragraph is not swallowed by the last item.
- Backspace on an empty item removes it, indentation included.
- Shift+Enter starts a new line inside the item, and Enter on that line starts the next item.
- Tab on a task item nests the next item under the bullet's text rather than after the checkbox, which Markdown read as plain text.

## 0.1.0 (2026-10-25)

First release.

- Live preview editor for Markdown files, opened on demand with Cmd+Shift+M (Ctrl+Shift+M) and swapped in place with the raw text editor.
- CommonMark and GitHub Flavored Markdown: headings, emphasis, links, images, lists, task lists, block quotes, tables, code blocks with syntax highlighting and YAML front matter.
- List editing: hanging indentation, Tab and Shift+Tab nesting, Enter to continue or leave a list.
- Formatting shortcuts, find and replace, Cmd+click to open links.
- Light and dark appearance.
- PDF export through a Chromium-based browser, saved next to the Markdown file.
