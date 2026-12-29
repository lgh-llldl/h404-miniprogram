"use strict";
const {label} = require("../mock/lib/display");
module.exports = async function allocate(tx, channel) {
  const row = await tx.one(`INSERT INTO daily_order_counters (business_date, channel, ordinal)
    VALUES ((clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date,$1,0)
    ON CONFLICT (business_date,channel) DO UPDATE SET ordinal=daily_order_counters.ordinal+1
    RETURNING to_char(business_date,'YYYY-MM-DD') AS day, ordinal`,[channel]);
  return label(channel,row.day,Number(row.ordinal));
};
