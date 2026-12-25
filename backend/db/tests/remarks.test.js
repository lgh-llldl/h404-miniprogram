"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { merchantRemark } = require("../../mock/lib/remarks");

test("保留套餐和备餐说明，隐藏独立或带地址上下文的单字符", () => {
  const address = { bedLabel: "A", contactName: "葱" };
  assert.equal(merchantRemark("套餐A，少辣，不要葱，多加一份，分开装，A，A床，上铺A，姓名：葱", address),
    "套餐A，少辣，不要葱，多加一份，分开装，***，***床，上铺***，姓名：***");
});

test("快照缺失时隐藏带标签的个人信息", () => {
  for (const label of "联系人 收货人 收件人 姓名 名字 称呼 电话 手机 手机号 联系电话 宿舍 寝室 楼栋 床位 房间".split(" "))
    for (const sep of ["：", ": ", " "])
      assert.equal(merchantRemark(label + sep + "张三，少辣"), label + sep + "***，少辣");
  assert.equal(merchantRemark("张三住东苑312，130-0000 0000", { contactName: "张三", roomNo: "312" }, "东苑"), "***住******，***");
});

test("无分隔符标签隐藏姓名、地址和电话", () => {
  assert.equal(merchantRemark("联系人张三，姓名张三，宿舍312，电话13812345678，少辣"),
    "联系人***，姓名***，宿舍***，电话***，少辣");
  const note = "套餐A，少辣，床位A，联系人王，收货人王，寝室3，房间3，楼栋东";
  for (const address of [undefined, { bedLabel: "A", contactName: "王", roomNo: "3", buildingName: "东" }])
    assert.equal(merchantRemark(note, address),
      "套餐A，少辣，床位***，联系人***，收货人***，寝室***，房间***，楼栋***");
});

test("保留标签后相邻的备餐说明和普通用语", () => {
  for (const suffix of ["（少辣）", "(少辣)", "/少辣", "／少辣", "少辣", "分开装"])
    assert.equal(merchantRemark("联系人：张三" + suffix), "联系人：***" + suffix);
  const note = "宿舍聚餐，分开装，电话联系，套餐A，少辣";
  assert.equal(merchantRemark(note), note);
});

test("按标签类型识别括号姓名、电话及连续地址片段", () => {
  for (const [note, expected] of [
    ["联系人（张三），少辣", "联系人（***），少辣"],
    ["宿舍：3栋 502室，少辣", "宿舍：***，少辣"],
    ["联系人张三，少辣", "联系人***，少辣"],
    ["联系人：张三，电话：13812345678", "联系人：***，电话：***"],
    ["床位A，联系人王", "床位***，联系人***"],
    ["联系人：张三加鸡蛋", "联系人：***加鸡蛋"],
    ["宿舍：东苑 3栋 502", "宿舍：***"],
    ["姓名(Alice)，收件人阿·明", "姓名(***)，收件人***"],
    ["联系人张三联系电话13812345678", "联系人***联系电话***"],
    ["楼：3，栋：5", "楼：***，栋：***"],
  ]) assert.equal(merchantRemark(note), expected, note);
});

test("无个人信息的备注原样保留", () => {
  for (const note of ["宿舍聚会请多给几双筷子", "套餐A，少辣", "不要葱", "电话联系，少辣",
    "宿舍聚餐，分开装", "宿舍要干净", "宿舍：聚餐", "电话：联系"])
    assert.equal(merchantRemark(note), note);
});

test("normalized phone spans preserve adjacent original text", () => {
  for (const number of ["１３８（００００）１２３４", "138/0000·1234", "138_0000.1234", "138•0000－1234"])
    assert.equal(merchantRemark("🍜２份，12:30，￥8.50，" + number + "少辣"), "🍜２份，12:30，￥8.50，***少辣");
  assert.equal(merchantRemark("联系138~0000~1234", { contactPhone: "１３８00001234" }), "联系***");
});

test("normalize address labels, snapshot fields and alternate phones without rewriting food notes", () => {
  const address = { roomNo: "502", contactName: "Ａlice", contactPhone: "13900009999" };
  for (const note of ["房间：５０２", "宿舍：５０２室"])
    assert.equal(merchantRemark(note), note.slice(0, 3) + "***");
  assert.equal(merchantRemark("🍜㍿５０２，Alice，备用联系138~0000~1234", address), "🍜㍿***，***，备用联系***");
  for (const sep of ["～", "〜", "|", "−"])
    assert.equal(merchantRemark(["138","0000","1234"].join(sep), address), "***");
  const note = "２份，￥８.５０，12:30，少辣，３~４双筷子";
  assert.equal(merchantRemark(note, address), note);
});

test("arbitrary Unicode separators in alternate phones and snapshot fields", () => {
  const address = { roomNo: "502", contactName: "张三", bedLabel: "A2", contactPhone: "222333444" };
  assert.equal(merchantRemark("送到5 0 2室，张 三收", address), "送到***室，***收");
  assert.equal(merchantRemark("联系99★222/333/444*55", address), "联系***");
  assert.equal(merchantRemark("13:00，￥18.50，￥12.00，少辣"), "13:00，￥18.50，￥12.00，少辣");
  for (const sep of ["、", "*", "☀️", "🧂", "\u2060", "\u200b", "\u202f", "-", "。 +"]) {
    for (const parts of [["138","0000","1234"], ["010","1234","5678"], ["222","333","444"]])
      assert.equal(merchantRemark("备用联系" + parts.join(sep), address), "备用联系***");
    assert.equal(merchantRemark("🍜㍿东" + sep + "苑，A" + sep + "2，张" + sep + "三收", address, "东苑"),
      "🍜㍿***，***，***收");
  }
});

test("preserve times, quantities and decimal prices", () => {
  for (const note of ["12:30送到，2份，8.00元", "🍜２份，12:30，￥8.50，少辣", "12:30，8.50，少辣"])
    assert.equal(merchantRemark(note), note);
});

test("local landlines retain adjacent quantities, prices and times", () => {
  for (const [note, expected] of [
    ["备用联系87654321，2份少辣", "备用联系***，2份少辣"],
    ["备用联系8765-4321，3份", "备用联系***，3份"],
    ["12:30，876 5432，￥8.50", "12:30，***，￥8.50"],
    ["备用联系８７６５．４３２１，12:30", "备用联系***，12:30"],
    ["备用联系8765*4321，12份", "备用联系***，12份"],
  ]) assert.equal(merchantRemark(note), expected, note);
});

test("numeric snapshots preserve ordinary times and prices outside address context", () => {
  const address = { roomNo: "123" };
  for (const note of ["12:30送到，少辣", "12.30", "￥123", "123元", "１２：３０，￥１.２３"])
    assert.equal(merchantRemark(note, address), note);
  for (const room of ["1 2 3", "1.23", "1、2*3"])
    assert.equal(merchantRemark("房间 " + room, address), "房间 ***");
});
