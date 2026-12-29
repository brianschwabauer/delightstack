---
'@delightstack/stripe': patch
---

`POST /checkout` for a recurring plan now returns 409 when the customer already has an active, trialing or past_due subscription, instead of starting a second subscription billed alongside the first. Send plan changes for such customers to `POST /subscription`. One-time purchases are unaffected.

A plan's `trial_days` now apply only to a customer's first subscription. A customer who has had any subscription before, canceled ones included, gets no trial from `POST /subscription` or `POST /checkout`, so canceling and subscribing again no longer restarts the trial.

`POST /subscription` and `POST /checkout` now return 400 for a plan marked `archived`, matching `GET /plan`, which already hides those plans.

`MeterDefinition.aggregation` no longer accepts `'max'`, which Stripe meters reject. A config that used it must switch to `'sum'`, `'count'` or `'last'`. The install instructions no longer tell you to add `stripe` yourself; it is already a dependency.
