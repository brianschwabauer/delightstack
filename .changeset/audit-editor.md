---
'@delightstack/editor': major
---

Content passed to the constructor or `setContent()` is now checked against the schema, not only for unknown node types. JSON whose structure the schema does not allow (text directly under `doc`, a paragraph inside a heading) throws the `invalid_editor_content` `DelightError` instead of loading and failing later inside an edit. A markdown paste whose parse the schema rejects is declined, and the paste falls through to the next handler.

`editor.doc` now leaves out in-flight upload placeholders, as `getJSON()` already did, so an autosave that reads `editor.doc` no longer stores a blob URL that turns into "Upload interrupted" after a reload.

Blocks get their `block_id` when content loads, in the constructor and in `setContent()`, read-only editors included. Before, content without ids kept `block_id: null` until the first edit. Ids the content already carries are kept.

The `EditorTransport` type is removed. It described a prosemirror-collab transport that nothing implemented; collaboration is the Loro-based binding from `@delightstack/crdt/prosemirror`, installed through the `history` option. Delete any import of `EditorTransport`.

An editor now only restores or marks "Upload interrupted" the upload placeholders it created itself. In a shared document (the Loro binding from `@delightstack/crdt/prosemirror`), a collaborator's in-flight placeholder used to be marked interrupted by the next edit anywhere else, so their finished upload could no longer find its node. Now it is left alone until the uploader's editor swaps in the result. A placeholder whose uploader closed the tab mid-upload stays a placeholder until someone deletes it.
