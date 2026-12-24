# H404 阶段 0/1 契约基线

给 B 组（11111）并行开发独立工作台小程序与事件消费端。业务状态只能通过 A 组 API 变更。

| 交付 | 路径 |
| --- | --- |
| ER 草案 | `docs/contracts/DB_ER.md` |
| SQL 迁移 | `backend/db/migrations/0001_init.sql` |
| OpenAPI 3.1 | `docs/contracts/openapi.yaml` |
| 事件契约 | `docs/contracts/events.md` |
| 事件 Schema / 样例 | `docs/contracts/schemas/`、`docs/contracts/samples/` |
| Mock 服务 | `backend/mock/` |

启动 Mock 与验收命令见 `backend/mock/README.md`。
