# H404 notification and workbench verification

Branch `feat/multi-merchant-mvp-2026-12-17` · Node v24.22.3 · mock providers only. See [API and account reference](notification-workbench-handoff.md).

## Commands and observed results

| Command | Result |
| --- | --- |
| `node --test --test-isolation=none backend/server.test.js` | PASS · tests 17, pass 17, fail 0. This is the only backend test file |
| `node --check backend/workbench/app.js` | PASS · exit 0, no output |
| `node scripts/smoke.js` | PASS · `smoke ok` |
| `node scripts/check-main-size.js` | PASS · `1999108 main package source bytes`, 892 bytes below 2,000,000. Source estimate only |
| `TEST_TCP=1 node --test --test-isolation=none backend/server.test.js` | BLOCKED · tests 17, pass 0, fail 17. Setup failed with `Error: listen EPERM: operation not permitted 127.0.0.1` |

The following customer entry scan returned no matches (exit 1 as expected).

```sh
git grep -nE '工作台|workbench|demo/hub|goHub' -- pages demo/orders
```

## Acceptance evidence

| Criterion | Result and evidence |
| --- | --- |
| Timeout escalation | PASS · fake clock checks 59,999 and 60,000 ms, one reminder per pending store, runner escalation, 120 s merchant escalation, acknowledgement suppression and SMS after 60 s unhandled. Cancellation and rejection stop pending timers |
| Reassignment revocation | PASS · old bearer receives 404 on original dispatch URL, detail and confirm. Withdrawal remains visible. New runner confirms and receives pickup points |
| Retry and fallback | PASS · SQLite restart preserves failed sends. Five-second retry succeeds for one message, third failure produces one mock SMS for another. Admin sees sent status, merchant sees no SMS records |
| Duplicate events | PASS · repeated payment and assignment produce one admin paid message and one dispatch. Cross-store payment produces distinct merchant notices. Delivery replay returns 404 without a second send |
| Reconnect | PASS · admin, runner and merchant cursors retrieve missed messages with scoped snapshots. Simulated disconnect shows 断线补单 and clears the ring after acceptance |
| Server permissions | PASS · missing token 401, customer and finance 403, wrong store and unassigned runner 404. Admin can dispatch, reassign and acknowledge |
| Customer entry removal | PASS · automated source test and grep above. Shared handler tests exercise customer orders and delivery updates. Home, global styles and tab bar unchanged |

The UI script test uses a simulated DOM and the actual in-process HTTP handler. Browser rendering, physical audio, WeChat Developer Tools and live TCP were not verified here. Audio requires a browser that permits Web Audio after login. Background polling may be throttled. Use local mock tokens only.

## Local demo on a machine with loopback access

1. From the repo root run `node backend/server.js /tmp/h404-stage3.sqlite` with a fresh database. In another terminal run `node scripts/demo-orders.js`. Save the printed main and sub-order IDs. This creates paid single-store and simulated cross-store orders.
2. Import the repo root in WeChat Developer Tools. For the local simulator allow requests to the development loopback server and use the default API base `http://127.0.0.1:4040`. Clear any custom override with `wx.removeStorageSync('h404_api_base')` in the simulator console. Open the customer orders tab, choose 顾客1 for chicken and 跨店 for the multi-store order. Open details and watch status changes during fulfillment. There is no workbench jump.
3. Open `http://127.0.0.1:4040/workbench/` in separate mobile-sized browser tabs. Click 登录 / 切换 for each demo session. Select 顾客 to see the server's HTTP 403. Switch to 炸鸡店 and verify the popup, pulsing indicator, sound if supported and accept confirmation. Mark ready. Use 披萨店 and 小吃店 for the two other parts. To test reconnect, take only the merchant tab offline for a poll, run the fixture script again, then restore connectivity.
4. In 管理员 dispatch to 骑手 01. Open `http://127.0.0.1:4040/workbench/?role=runner&id=MAIN_ID` with the printed main ID substituted and log in as 骑手 01. Reassign to 骑手 02 in admin. The old link shows HTTP 404. Log in as 骑手 02, confirm, pick up all ready parts and confirm delivery. Check the customer detail again.
5. Leave another dispatch unconfirmed for 60 s or leave a merchant order pending for 120 s. Check urgent alerts separately from the main-order feed. Tap 已接手 on one and leave another open for 60 s to see mock SMS status. Reject a fresh pending order to exercise full cancellation. All adapters record locally.

## Local commit location

The original worktree could not create Git index.lock on the read-only metadata mount. A local clone at `/tmp/h404-stage3.MGXE70/repo` holds the commit on the same branch and base. The original working files remain edited. The adjacent `stage3.bundle` contains the branch update. No push, merge or deployment.
