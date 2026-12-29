---
"@delightstack/crdt": patch
---

The ProseMirror binding now seeds an empty document with the same operations on every device. Before, each device seeded the root with its own write, so two devices that seeded one document before either had seen the other (one wrote a new note offline, the other opened it before that body reached the server) created two `children` lists at one map key, and the merge kept one: about half the time, everything the first device wrote was gone on every device. The seed is built from the schema's empty document under a peer id hashed from its own encoded operations (so two builds that write different operations can never put them under one id) and imported, and the editor's own document is reconciled on top as before. The seed's peer id is kept below 2^32, so a bare seed loses the tie to a whole-document write made without an editor (`commitPmDoc` onto an empty root): a capture survives the other device having opened the note.
