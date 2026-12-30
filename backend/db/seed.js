"use strict";

// 只补齐 PG01 测试记录。定价、会员、报酬和能力开关由 0001 管理。
async function seed(db) {
  return db.withTransaction(async tx => {
    const inserted = {};
    async function add(table, sql, values) {
      inserted[table] = (await tx.query(sql, values)).rowCount;
    }

    await add("campuses",
      "INSERT INTO campuses (id, name, status) VALUES ($1, $2, 'open') ON CONFLICT (id) DO NOTHING",
      ["pg01_campus", "PG01 隔离测试校区"]);
    await add("buildings",
      `INSERT INTO buildings (id, campus_id, name, status) VALUES ($1, $2, $3, 'open')
       ON CONFLICT DO NOTHING`,
      ["pg01_building", "pg01_campus", "PG01 测试楼"]);
    await add("users",
      "INSERT INTO users (id, display_name, status) VALUES ($1, $2, 'active') ON CONFLICT (id) DO NOTHING",
      ["pg01_customer", "PG01 虚拟顾客"]);
    await add("user_roles",
      "INSERT INTO user_roles (id, user_id, role) VALUES ($1, $2, 'customer') ON CONFLICT DO NOTHING",
      ["pg01_customer_role", "pg01_customer"]);
    return inserted;
  });
}

module.exports = { seed };
