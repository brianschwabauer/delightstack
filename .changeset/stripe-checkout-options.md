---
"@delightstack/stripe": minor
---

`checkout_options` in the billing config: extra Stripe Checkout Session parameters for POST /checkout (terms-of-service consent, custom text, and the like), as an object or a function of the plan. The package's own parameters (mode, customer, line items, return URL, metadata, invoice and trial settings) always win.
