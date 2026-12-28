# 订单消息 MVP v1 (bc0e34a)
前缀 /api/v1，Bearer，原 {code:"OK",data,requestId,message}。全部 POST 需要 Idempotency-Key，同一操作重试沿用，换内容换键。
T={threadId,orderId,orderNo,channel:"hot_food"|"convenience",peerRole:"merchant"|"runner"|"support",peerLabel,lastText,updatedAt,unreadCount,canReply,readOnlyReason:null|"ORDER_CLOSED"|"REPLY_LIMIT"}。peerRole 始终为业务方，工作台对端标签为顾客。
M={messageId,threadId,seq,side:"customer"|"merchant"|"runner"|"support",text,createdAt,mine:boolean}
GET /order-threads?cursor=... -> {items:T[],nextCursor:string|null}
POST /orders/:id/support-grant {} -> {supportGrantId} 仅明确授权管理员，指定订单点击官方客服联系前调用。TEST 演示 adm_demo。
POST /orders/:id/order-threads {text,merchantOrderId} 或 {text,taskId} 或 {text,supportGrantId} -> {threadId,thread:T,message:M}。仅工作人员。id 是主订单。
GET /order-threads/:id/messages?before=... -> {thread:T,items:M[],nextCursor:string|null} 页内按 seq 升序，nextCursor 用作 before。
POST /order-threads/:id/messages {text} -> {threadId,thread:T,message:M}
POST /order-threads/:id/read {throughSeq:number} -> {threadId,throughSeq,unreadCount}
文字 1–200 字，拒绝联系方式/链接/附件。错误 400 VALIDATION_ERROR 或 CONTENT_REJECTED，401 UNAUTHORIZED，403 FORBIDDEN，404 NOT_FOUND，409 THREAD_READ_ONLY 或 IDEMPOTENCY_CONFLICT，429 RATE_LIMITED，503 REVIEW_UNAVAILABLE。仅 TEST 模拟审核。保留 /messages 系统通知。

编号兼容增量：订单及 T 将增加 displayOrderNo:string|null、businessDate:YYYY-MM-DD|null。前端仅显示 displayOrderNo ?? orderNo，历史回退 orderNo。所有 API 路由仍传 orderId，业务核对继续使用原 orderNo，严禁短号替代。

0028 样例：channel=convenience 第1/500/501单 displayOrderNo="000"/"499"/"1000"，hot_food 对应 "500"/"999"/"1500"。businessDate="2026-06-01"（北京时间）。每渠道第5001单起短号为空，日期非空，展示原 orderNo。创建、客户订单、商户子单、跑腿任务、会话沿用此字段；不传短号给写接口。
