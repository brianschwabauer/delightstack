---
'@delightstack/components': minor
---

Form: works with SvelteKit form actions. With `action` (or `method="post"` for a page's default action), a submit that passes validation goes to the action, as a native post or through `use:enhance` attached with `{@attach fromAction(enhance)}`, and keeps the button that was pressed. An invalid submit never reaches `enhance`. `errors` shows the field errors an action returns with `fail()`. Other attributes and attachments now pass through to the `<form>`.
