---
'@delightstack/stripe': patch
---

- `onOneTimePurchase` runs only once a purchase is paid. A delayed method such as a bank debit completes checkout before the money arrives; that purchase is now granted from `checkout.session.async_payment_succeeded` instead of at checkout, and a debit that fails is never granted. Register that event on any production webhook endpoint you created yourself (dev mode registers it for you).
