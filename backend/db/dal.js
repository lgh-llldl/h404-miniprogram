"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");

function createDal(pool) {
  const transactions = new AsyncLocalStorage();

  function scope(state) {
    if (state && (!state.open || state.child)) throw new Error("TRANSACTION_SCOPE_INACTIVE");
    if (state?.transaction.failure) throw state.transaction.failure.error;
    return state;
  }

  // 嵌套层使用同一连接，只允许按栈顺序进入和退出保存点。
  async function nested(parent, fn) {
    const { client, transaction } = parent;
    const name = "h404_sp_" + (parent.depth + 1);
    const child = { client, transaction, depth: parent.depth + 1, open: true };
    parent.child = child;
    try {
      await client.query("SAVEPOINT " + name);
      try {
        const value = await transactions.run(child, fn, access(child));
        scope(child);
        await client.query("RELEASE SAVEPOINT " + name);
        return value;
      } catch (error) {
        try {
          await client.query("ROLLBACK TO SAVEPOINT " + name);
          await client.query("RELEASE SAVEPOINT " + name);
        } catch {
          // 清理失败时保留最初的错误。即使上层捕获，也不能提交状态未知的事务。
          transaction.failure ??= { error };
        }
        throw error;
      }
    } finally {
      child.open = false;
      parent.child = null;
    }
  }

  async function outer(fn) {
    const client = await pool.connect();
    const state = { client, transaction: {}, depth: 0, open: true };
    let discard = false;
    try {
      await client.query("BEGIN");
      const value = await transactions.run(state, fn, access(state));
      scope(state);
      const result = await client.query("COMMIT");
      // PostgreSQL 在被回调吞掉的 SQL 错误之后会将 COMMIT 变成 ROLLBACK。
      if (result.command !== "COMMIT") throw new Error("TRANSACTION_ABORTED");
      return value;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      if (state.transaction.failure) throw state.transaction.failure.error;
      throw error;
    } finally {
      state.open = false;
      client.release(discard || !!state.transaction.failure);
    }
  }

  function access(bound) {
    const current = () => scope(bound || transactions.getStore());

    async function query(text, values = []) {
      return (current()?.client || pool).query(text, values);
    }

    async function many(text, values) {
      return (await query(text, values)).rows;
    }

    async function one(text, values) {
      const rows = await many(text, values);
      if (rows.length > 1) throw new Error("EXPECTED_AT_MOST_ONE_ROW");
      return rows[0] ?? null;
    }

    async function withTransaction(fn) {
      const parent = current();
      return parent ? nested(parent, fn) : outer(fn);
    }

    return { query, one, many, withTransaction, inTransaction: () => !!current() };
  }

  return access();
}

module.exports = { createDal };
