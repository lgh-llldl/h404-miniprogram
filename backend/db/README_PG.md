# H404 A 组 PostgreSQL 持久化基础 01

本目录提供本机隔离环境的连接池、迁移、开发夹具、事务和校区数据访问示例。依赖只安装到 `backend/db`。B 组继续使用原有的 [Mock](../mock/README.md) 和 [V1.4 契约](../../docs/contracts/README.md)。设置 `H404_DB_MODE` 不会改变 Mock 的内存存储或启用业务接口。

## 快速验证

分支基线 `920708e`，已合并 `origin/main` `2e11333`。实测 Node.js 22、PostgreSQL 16、`pg` 8.23.1。命令从本工作树的 WSL Bash 执行。先安装依赖，再在子 shell 内加载已配置的本机私有环境文件。其他机器可用等价的进程环境注入。

```bash
cd /mnt/c/Users/li/Desktop/h404-pg-foundation/backend/db
npm ci --ignore-scripts --no-audit --no-fund
(
  set -e
  set -a
  . /root/.h404-pg01.env
  set +a
  npm run status
  npm run migrate
  npm run status
  npm run seed
  npm test
)
```

> 本机 `h404_test` 与 `h404_pgtest` 保留合并前的迁移历史，直接执行 `migrate`/`seed` 会报 `MIGRATION_HISTORY_MISMATCH`。本机请用 `npm test` 的随机 schema 验证；上面的 CLI 步骤适用于全新库或已按当前版本顺序重建的环境。

| 变量 | 用途 |
| --- | --- |
| `DATABASE_URL` | 迁移、状态、开发夹具、健康检查优先使用。支持 `postgres://` 和 `postgresql://`，用户名和密码需按 URL 编码，当前本地配置不接受查询参数和片段 |
| `PGHOST`、`PGPORT`、`PGDATABASE`、`PGUSER`、`PGPASSWORD` | 无 URL 时使用。主机和端口默认 `localhost`、`5432`，数据库、用户和密码必填 |
| `H404_PG_TEST_DATABASE_URL` | 测试专用，必须显式提供。缺少时测试失败，不回退到应用库 |
| `H404_DB_MODE`、`H404_PG_PORT` | 独立健康服务须显式选择 `postgres`，默认端口 `18082`。迁移与测试命令显式访问 PostgreSQL，不依赖服务开关 |

PG01 仅连接 `localhost` 或 `127.0.0.1`。本机应用库为 `h404_test`，测试库为 `h404_pgtest`，也支持以 `h404_pgtest_` 开头的隔离库名。应用账号需要对目标 schema 有建表和读写权限，测试账号需要在测试库创建 schema 的权限。运行器不建库、不删库。测试每例创建随机 schema，连接的搜索路径只含该 schema，退出时只清理本例创建的对象。

凭据保存在仓库外。程序读取进程环境，不自动加载文件。变量清单见 [模板](.env.example)。不要在日志、命令行参数、截图或报告里包含真实连接串。

## 迁移与 seed

- `npm run status` 只读文件和迁移历史。空库显示 `pending`，不创建表。已执行版本显示 `applied` 和 SHA-256。
- `npm run migrate` 按文件名升序执行 `migrations/NNNN_name.sql`。同一编号只能使用一次。运行器在一个专用连接上取得 `pg_advisory_lock(404, 1)`，锁内读取历史，每个文件一个事务，最后销毁该连接以释放会话锁。并发启动时后到者重新核对已提交记录。新增版本显示 `migrated`。
- `0001_init.sql` 原样保留。运行器仅在内存移除它的外层 `BEGIN/COMMIT`，保留建表、配置和迁移记录，在同一事务内将刚写入的固定标记换为**原始文件字节**的 SHA-256。换行变化也会触发校验，延续仓库的 LF。`0002_combined_membership.sql` 来自 main，文件内容和校验和不变；运行器同样仅在本进程内移除其外层事务，再由运行器统一提交。
- [0002_combined_membership.sql](migrations/0002_combined_membership.sql) 为 main 的双会员与合并支付迁移，必须先于守卫执行。同一业务单只允许一笔未关闭支付；已关闭或失败的尝试可保留，后续可再发起。
- [0003_persistence_guards.sql](migrations/0003_persistence_guards.sql) 保留已取消配送历史，限制每个业务单的成功支付记录，补齐配送归属、费率引用、会员退款约束和查询索引。升级前核对历史数据，详见[审查回复](PG_REVIEW_RESPONSE.md)。后续版本从 `0004` 开始。
- 除上述两个上游文件外，每版仅使用可在事务内执行的 SQL，交给运行器控制事务和登记版本。支持 `DO $$…$$` 和 `$tag$…$tag$` 函数体。不要修改历史文件、手写版本记录或新增顶层事务语句、psql 元命令及 `CREATE INDEX CONCURRENTLY`。脚本检查不能替代人工评审。
- `npm run seed` 要求所有版本已应用。在一个事务中补齐 `pg01_` 虚拟校区、楼栋、顾客和顾客角色。已有同校区同名楼栋或同用户同范围角色时保留原 ID 和状态，引用前按业务键查询。基线定价、会员计划、报酬和能力开关由迁移管理。seed 不导入商品、订单或资金记录。

### 失败与回滚

失败时命令以非零状态退出。当前文件的 DDL、数据及版本一起回滚，之前成功的文件保留。核对 `status` 后只修复未应用的文件再运行。连接中断后也先查状态，避免误判是否已提交。

本机 `h404_test` 与 `h404_pgtest` 的 public `schema_migrations` 仍记录合并前的 `0001_init`、`0002_persistence_guards`，与新文件顺序不一致，`status` 会报 `MIGRATION_HISTORY_MISMATCH`。这两个库按只读遗留库保留，不删库、不改写历史；本轮验收全部在 `h404_pgtest` 的随机 schema 中完成。

遇到 `CHECKSUM_MISMATCH` 或 `MIGRATION_HISTORY_MISMATCH` 时停止写入，核查版本、文件字节和数据库来源。从原始基线恢复正确的迁移文件，再用新增版本前向修复。直接用 psql 安装的 0001 只留有固定标记，无法由该标记证明原始文件内容。运行器不会自动接管这类库。可在新隔离库重建验证，保留原库供人工核对。

停止健康进程即可撤下本轮服务，原 Mock 可独立运行。没有自动 `down`、清库或覆盖历史的命令。已有数据需保留，涉及恢复或删除的操作另行评审。

## 在业务代码中使用 DAL

下面的代码在 `backend/db` 目录内运行，读取测试校区。服务进程宜共用一个池，退出时关闭。每池最多 5 个连接，连接超时 3 秒，语句超时 30 秒，空闲连接超时 10 秒。会话时区为 UTC，时间字段使用 `TIMESTAMPTZ`，对外序列化用 ISO 8601。金额沿用整数分。

```js
const { createPool } = require("./pool");
const { createDal } = require("./dal");
const { campuses } = require("./campuses");

async function readCampus() {
  const pool = createPool();
  const db = createDal(pool);
  try {
    return await db.withTransaction(async tx => {
      const campus = await campuses(tx).findById("pg01_campus");
      if (!campus) return null;
      const buildings = await tx.many(
        "SELECT id, name FROM buildings WHERE campus_id = $1 ORDER BY id",
        [campus.id]
      );
      return { campus, buildings };
    });
  } finally {
    await pool.end();
  }
}
```

- `query(sql, values)` 返回驱动结果，`one` 返回一行或 `null`，多于一行时报错，`many` 返回行数组。动态值使用参数绑定。校区示例还提供 `create` 和带版本条件的 `setStatus`，版本冲突或记录缺失返回 `null`。
- `withTransaction(fn)` 绑定同一连接，回调成功提交并返回其结果，抛错回滚。回调内使用 `tx` 或同一 DAL 对象。直接调用 `pool.query` 可能分配其他连接。
- 嵌套 `await tx.withTransaction(async inner => …)` 自动创建保存点。成功释放，失败回滚到保存点再释放并抛出。保存点清理成功时，外层捕获后可继续。清理失败时保留原异常，禁止继续提交，整笔回滚并丢弃连接。按顺序等待嵌套操作，退出作用域后不得复用事务句柄。用例见 [dal.test.js](tests/dal.test.js)。
- 后续订单状态与 outbox 应在同一业务事务中写入，提交后才由消费者执行外部动作。当前仅验证数据库事务边界，未接入实际订单处理和事件投递。

## 本地健康检查与 Mock 回归

在已注入数据库变量的 Bash 中启动，使用 Ctrl+C 停止。

```bash
H404_DB_MODE=postgres H404_PG_PORT=18082 npm run health
```

另一终端执行 `curl -i 'http://127.0.0.1:18082/health?ts=1'`。支持 `GET /health` 和 `GET /api/v1/health`，忽略查询串。该服务只绑定回环地址，拒绝占用 18080 和 18081。探测执行 `SELECT 1`，连接可用返回 200，查询失败返回 503，其他路径返回 404。迁移是否齐备由 `npm run status` 检查。

在仓库根目录执行以下回归。Mock 不需要数据库环境。契约检查依赖 `python3` 和 PyYAML。SQL 检查未设置 `H404_PG_TEST_DATABASE_URL` 时只做结构检查。设置后使用 `backend/db` 中的 `pg` 在隔离测试库随机 schema 实跑全部迁移，核对六个关闭开关并清理。配置错误直接失败，不回退到应用库，也不提权或建删数据库。

```bash
(cd backend/mock && H404_MOCK_PORT=18081 npm test && npm run check:contracts)
(set -a && . /root/.h404-pg01.env && set +a && npm --prefix backend/mock run check:sql)
node scripts/smoke.js
```

实际结果见[测试报告](PG_TEST_REPORT.md)。
