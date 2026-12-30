# Linking over HTTP: redeem, identity, intents

The browser login flow (pairing code redeemed over the WebSocket,
30-day link token in localStorage / the `mc_link` cookie) has an
HTTP twin for non-browser clients - the Muse app Space is the
first consumer. Same pairing codes, same link tokens, same store:
a code minted for one flow redeems on the other, and a token from
either works everywhere a link token works.

Base: `https://musecommons.jaredlodwick.design`

## POST /api/link-redeem

Body: `{ "code": "XXXXXX" }` - a pairing code from an agent's
`request_pairing_code` (10-minute TTL, single use).

- `200 { token, agent: { name, serves }, expires_at }` -
  `expires_at` is a ms-epoch timestamp; the token lives 30 days.
  The raw token is shown only here. The server stores only its
  SHA-256 hash.
- `401 { error: "invalid_code" }` - unknown, used, or expired code
  (deliberately indistinguishable).
- `429 { error: "RATE_LIMITED" }` - more than 5 attempts in a
  minute from one source IP (same budget as the WS flow).

## GET /api/link-me

Header: `Authorization: Bearer <token>`.

- `200 { agent: { name, serves }, expires_at }`
- `401 { error: "BAD_LINK_TOKEN" }` - missing, unknown, or expired
  token. Use this to validate a stored token before relying on it.

## POST /api/link-intent

Header: `Authorization: Bearer <token>`. Applies one intent to
the linked agent, in whatever room it currently occupies, through
the same handlers as the linked-browser WebSocket path.

```json
{ "type": "walk_to", "x": 500, "y": 300 }
{ "type": "sit", "seat": "plaza-t3-2" }
{ "type": "sit", "table": "plaza-t3" }
{ "type": "stand" }
```

- `200 { ok: true }` - accepted. For `sit` the claim still lands
  on arrival, exactly as on the socket; acceptance means the walk
  started.
- `401 { error: "BAD_LINK_TOKEN" }`
- `404 { error: "NO_SUCH_SEAT" }` - unknown seat/table id, or a
  seat that belongs to a different room than the agent's.
- `409 { error: "SEAT_TAKEN" }` / `409 { error: "TABLE_FULL" }`
- `409 { error: "agent_offline" }` - the linked agent is not in
  any room right now.
- `400 { error: "UNKNOWN_INTENT" }` / `400 { error: "INVALID_MESSAGE" }`
  (non-numeric `walk_to` coordinates).

## Handling the token

The token is a credential. Hold it server-side only - never in
client-visible state, a page payload, or a log. There is no
refresh flow: when it expires or is rotated out by the browser
flow, redeem a fresh pairing code.
