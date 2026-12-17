# H404 mobile workbench · Stage 1

## Stage 2 edit boundary

Antigravity may edit exactly these three files.

- `backend/workbench/index.html`
- `backend/workbench/app.js`
- `backend/workbench/style.css`

The server loads these files at startup. Restart after editing. Run `node backend/server.js /tmp/h404.sqlite` on a machine that allows local listening and open `http://127.0.0.1:4040/workbench/`. Omitting the database path uses memory. The customer app uses the same server and SQLite orders. The existing customer list polls events and detail reloads every three seconds. Backend order changes and refresh events are available immediately.

## Mock sessions and links

Enter a test token in the login form. Every data request requires `Authorization: Bearer <token>`. The scaffold holds it in memory until reload. No cookies, token exchange or real WeCom login. These predictable local fixtures have no expiry. Keep this server private to development.

| Token | Scope |
| --- | --- |
| merchant1, merchant2, merchant3 | s1, s2, s3 respectively, initially on duty |
| runner, runner2 | Current active assignments only in the web workbench |
| admin | Owner and on-duty dispatcher, all main orders and alerts |
| customer, customer2 | Own customer orders only |
| simulator | Customer fixture allowed to create cross-store orders |
| finance | Refund processing only among the actions below |

`GET /workbench/`, `/workbench/app.js` and `/workbench/style.css` serve public static assets. WeCom sends relative links of the form `/workbench/?role=merchant&id=<subOrderId>`, `/workbench/?role=runner&id=<orderId>` or `/workbench/?role=admin&id=<orderId>`. Initial navigation without a bearer returns HTTP 401 with the login HTML only. After login fetch that same URL with the bearer to validate and obtain the scoped order as JSON. A supplied role must match the session. Withdrawal and stop notices have no link. Never put credentials in a link. Refresh from sync after actions and discard any orders missing from the new snapshot.

JSON success is HTTP 200. Errors are `{"error":status}` with 400 for invalid input, 401 for bad or absent credentials, 403 for forbidden roles, 404 for missing or inaccessible orders and 409 for invalid transitions. The login HTML above is the navigation exception. POST uses JSON, with `{}` for empty actions.

## Workbench API

- `GET /workbench/sync?after=0` returns `{role,store?,orders,cursor,messages,alerts,fallbacks}`. Store is the merchant store ID. Admin fallbacks contain {source,status,reason,id} where source is the original message sequence. Other accounts receive an empty array. Use a nonnegative integer cursor, initially zero. Replace orders and open alerts on every response. Append messages with seq greater than after and save cursor per account after processing. Gaps are normal. Replay from zero for history. The complete snapshot also catches changes without a notification. Runner history excludes inaccessible dispatches but retains withdrawal and stop notices. The scaffold polls every three seconds. Ring and show a dialog for popup messages after an audio-enabling user gesture.
- `GET /workbench/orders/<id>` returns one row from that role's snapshot. Merchant IDs are sub-order IDs. Merchant rows contain `{id,store,name,items,amount,state,picked,packs}`. Items contain `{id,name,price,store,main,qty}`. Money is integer fen. Runner rows contain `{id,state,confirmed,address,pickups:[{store,name,state,picked}]}`. Address contains area, dorm, bed and phone. Admin rows contain `{id,customer,simulation,address,parts,note,coupon,discount,payment,state,tickets}` with optional paidAt, runner, assignedAt, version and confirmed. Parts are merchant rows. Payment contains id, amount and state. Tickets contain id, kind, state and optional note and reply.
- Messages contain `{seq,key,to,id,type,channel,at,status,attempts,due,popup}` with optional link, urgent, ack, part and version. Times are Unix milliseconds. Channel is wecom. Status is pending, sent, failed or obsolete. Merchant types are new and remind. Runner types are dispatch, withdraw and stop. Admin types are paid and urgent no_staff, rejected, merchant_timeout and runner_timeout. Alerts contain all unacknowledged urgent message records without the computed popup field.
- `POST /workbench/alerts/<seq>/ack` accepts `{}` from admin and returns the record with ack true (已接手). Repeating is safe.

All actions below use `POST /workbench/orders/<id>/<action>`. They share the existing `POST /orders/<id>/<action>` implementation. Success returns the updated scoped row, or `{id,state}` after delivery removes runner access.

| Role | Action | Body and effect |
| --- | --- | --- |
| merchant | accept, reject, ready | `{}` accept or reject pending, ready after acceptance. Rejection cancels sibling parts and starts refund |
| admin | assign | `{"runner":"runner"}` on an active unassigned order |
| admin | reassign | `{"runner":"runner2","version":1}` using current numeric assignment version. Same runner is a no-op |
| admin | cancel | `{}` cancels all active parts and starts refund |
| runner | confirm | `{}` confirms current dispatch |
| runner | pickup | `{"store":"s1"}` for a ready part once none are pending. Legacy pickup also implies confirmation |
| runner | deliver | `{}` once all parts picked. Replays return 404 after access ends |

## Shared server fixtures and reliability

- `POST /duty` as merchant or `POST /subscription` as customer takes and returns `{"enabled":true}` or false. Customer consent defaults off. Missing consent or template skips delivery, cancellation and refund sends without changing order access.
- As simulator, `POST /orders` with `{"items":[{"id":"pizza","price":2500,"qty":1},{"id":"snack","price":600,"qty":1}],"amount":3100,"address":{"area":"东区","dorm":"A","bed":"1","phone":"13800000000"}}`. POST its payment object to `/orders/<id>/notify` as the same user. Inspect `GET /orders/<id>` and `GET /events?after=0` for customer updates. Finance posts `{}` to `/orders/<id>/refund` when refund_pending.
- The snapshot persists orders, timestamps, event history and keyed outbox together before sending. One server process per database. Pending merchants get one reminder at 60 seconds and admin escalation at 120. No duty staff triggers immediate escalation. Unconfirmed assignments escalate at 60 seconds. Urgent alerts require explicit acknowledgement. Unhandled alerts fall back to admin SMS after 60 seconds. Exhausted WeCom sends also trigger one SMS per source. Each channel gets three attempts five seconds apart.
- `require('./backend/server')(path,{now,adapters,templates})` accepts a millisecond clock function, a map of wecom, wechat_subscribe and sms adapters, and template IDs keyed by delivered, cancelled and refunded. Defaults are local mocks. Each synchronous `send(message)` succeeds or throws. Deduplicate by key across crash recovery. Inspect `app.adapters.wecom.sent` and `.attempts`, set `.failures` to the number of next calls to fail. Advance the injected clock and call `app.tick()` or use the automatic one-second interval. There is no public tick endpoint.
- Run `node backend/server.test.js`, `node scripts/smoke.js` and `node scripts/check-main-size.js`. Leave TEST_TCP unset for in-process tests.
