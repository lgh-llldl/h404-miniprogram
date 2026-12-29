'use strict';
// Reuse the exact two mini-program page entry points against an isolated database.
process.env.H404_INBOX_PG='1';
process.env.H404_CHECK_DISPLAY='1';
require('../../scripts/inbox-http.test');
