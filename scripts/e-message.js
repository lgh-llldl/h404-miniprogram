"use strict";
const assert = require("node:assert/strict");
const api = require("../utils/messageApi");
let page;
global.Page = p => { page = p; };
require("../pages/messages/messages");
page.setData = patch => Object.assign(page.data, patch);
api.fetchMessages = async () => ({ unreadCount: 2,
  items: ["a","b"].map(messageId => ({messageId,isUnread:true})) });
api.markMessageRead = async messageId => {
  if (messageId === "a") throw Error("offline");
  return {messageId,readAt:new Date().toISOString(),unreadCount:1};
};
(async () => {
  await page.load();
  assert.equal(page.data.unreadCount,1);
  assert.deepEqual(page.data.items.map(x=>x.isUnread),[true,false]);
  const auth = require("../utils/auth");
  const proof = require("../utils/privateProof");
  require("../utils/vip").mock.baseURL = "http://127.0.0.1:18111/api/v1";
  let token="test", calls=0;
  auth.getSession = () => ({token});
  auth.isSessionExpired = () => false;
  const path="/api/v1/delivery-proofs/proof_abcdefgh";
  global.wx={getAccountInfoSync:()=>({miniProgram:{envVersion:"develop"}}),downloadFile(o) {
    assert.equal(o.url,"http://127.0.0.1:18111"+path);
    assert.equal(o.header.Authorization,"Bearer test");
    if (++calls===2) token="other";
    o.success({statusCode:200,tempFilePath:"temp"});
  }};
  assert.equal(await proof("https://example.invalid"+path),"");
  assert.equal(await proof(path),"temp");
  assert.equal(await proof(path),"");
  assert.equal(calls,2);
  console.log("message partial acknowledgement and private proof session OK");
})();
