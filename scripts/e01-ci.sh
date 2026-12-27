#!/bin/bash
set -euo pipefail
sha256sum -c scripts/e01-migrations.sha256
for s in smoke store vip cart-checkout home-v2 customer-ux store-ux e-message; do node scripts/$s.js; done
npm --prefix backend/mock run check:contracts
npm --prefix backend/mock test
node backend/mock/tests/membership.test.js
E01_FULL=1 bash backend/b-integration/run.sh
