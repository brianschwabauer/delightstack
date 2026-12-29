---
'@delightstack/mcp': minor
---

New `resolveGrant` option on `createOauthProvider`, called on every refresh with `{ subject, org_id, scopes }`. Return the scopes the subject still holds in that org and the refreshed token is narrowed to the overlap; return `null`, or scopes that do not overlap, and the grant's row is deleted and the refresh refused with `invalid_grant`. Supply it so a user removed from an org stops getting that org's tokens at their next refresh. Without it, refresh keeps the scopes granted at consent.

Dynamic client registration now refuses `client_uri`, `logo_uri`, `policy_uri` and `tos_uri` values that are not `https:` URLs (`javascript:`, `data:` and `http:` included), since the consent page renders them on the issuer's origin. It also refuses a `client_name`, `software_id` or `software_version` over 200 characters, any URI over 2,000 characters, and more than 20 `redirect_uris`. All of these get a 400 with `invalid_client_metadata`, or `invalid_redirect_uri` for the redirect URI limits.

With a session store configured, a POST other than `initialize` that has no `Mcp-Session-Id` header now gets a 400 JSON-RPC error. Before, it was processed with no session. Spec-following clients already send the header and need no change.
