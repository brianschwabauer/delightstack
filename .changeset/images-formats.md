---
'@delightstack/images': minor
---

Every variant comes out in the format it asks for.

- **SVG:** all variants are drawn from the sanitized SVG at the size asked for, next to the `original`. Only the `original` was made before. The container has a font now, so text in an SVG or a watermark is no longer drawn as empty boxes.
- **Animations:** a `jpeg`, `png` or `avif` variant is a still of the first frame in that format. All of them were animated WebP before, whatever they asked for. **If your variants are AVIF and you want animations to keep moving, use `format: 'webp'`.** Without `variants`, the defaults still become animated WebP for an animated upload.
- **JPEG:** `background` on a variant sets the color behind see-through parts, as any CSS color. JPEG has no transparency; without `background` they are white, as before.
