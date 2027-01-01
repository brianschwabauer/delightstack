---
'@delightstack/styles': patch
---

A link without a class is underlined in dev too. The Vite plugin names Svelte's scope class `s-<hash>` in dev and `svelte-<hash>` in a build, and the rule only knew the second, so links in styled components had no underline until the app was built.
