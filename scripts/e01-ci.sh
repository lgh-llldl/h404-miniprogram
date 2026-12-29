#!/bin/bash
set -euo pipefail
sha256sum -c scripts/e01-migrations.sha256
node scripts/ui-inventory.js >/dev/null
for s in smoke verify-ad-data test-showcase store vip cart-checkout cold-checkout package-audit banner-support home-v2 customer-ux store-ux e-message; do node scripts/$s.js; done
npm --prefix backend/mock run check:contracts
npm --prefix backend/mock test
node backend/mock/tests/membership.test.js
H404_MOCK_SERVER="$PWD/backend/mock/server.js" node --test scripts/inbox-http.test.js scripts/inbox-session.test.js scripts/joint-ux.test.js scripts/b1.test.js scripts/package-paths.test.js scripts/bed-number.test.js scripts/delivery-text.test.js
H404_MOCK_SERVER="$PWD/backend/mock/server.js" node --test backend/workbench/tests/*.test.js backend/b-notify/tests/*.test.js
E01_FULL=1 bash backend/b-integration/run.sh
