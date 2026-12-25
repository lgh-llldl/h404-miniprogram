"use strict";

// db 可以是连接池上的 DAL，也可以是 withTransaction 回调收到的 tx。
function campuses(db) {
  return {
    create({ id, name, status }) {
      return db.one(
        "INSERT INTO campuses (id, name, status) VALUES ($1, $2, $3) RETURNING *",
        [id, name, status]
      );
    },
    findById(id) {
      return db.one("SELECT * FROM campuses WHERE id = $1", [id]);
    },
    setStatus(id, version, status) {
      return db.one(
        `UPDATE campuses SET status = $3, version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $2 RETURNING *`,
        [id, version, status]
      );
    }
  };
}

module.exports = { campuses };
