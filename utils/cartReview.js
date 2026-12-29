const { findFood, foodImage, packagingOptions } = require("../data/menu");
const { getSelected } = require("../data/coupons");
const { yuan } = require("../data/vip-config");
const vip = require("./vip");

const defaultPack = packagingOptions.filter(p => p.default).map(p => p.label).join(" · ");

// Cart storage and old orders contain IDs and options, not the catalog photos.
// The main package cannot require pages/store/catalog from the store subpackage.
function displayCart(raw) {
  return raw.map(item => {
    const food = findFood(item.id);
    // Only numbered catalog items have photos. Legacy IDs use the checkout placeholder.
    const shop = /^shop-(\d{2}-[a-z0-9-]+)$/.exec(item.id);
    const image = food ? foodImage(item.id) : shop ? "/pages/store/" + shop[1] + ".jpg" : "";
    const packs = (item.packs || []).join(" · ");
    const spec = food && packs === defaultPack ? "" : packs;
    return {
      ...item, cartKey: item.cartKey || item.id, image,
      description: food ? food.desc : "",
      packsText: spec, line: yuan(Math.round(item.price * 100) * item.num)
    };
  });
}

function sameCart(raw, displayed) {
  return raw.length === displayed.length && raw.every((item, i) => {
    const row = displayed[i];
    return item.id === row.id && (item.cartKey || item.id) === row.cartKey &&
      item.num === row.num && JSON.stringify(item.packs || []) === JSON.stringify(row.packs || []);
  });
}

function applyQuote(page, quote) {
  const bill = vip.bill(quote);
  const cart = page.data.cart.map((row, i) => ({ ...row, line: yuan(quote.items[i].lineSubtotalFen) }));
  page.setData({
    cart, quote, bill, total: bill.subtotal, payTotal: bill.total,
    loading: false, error: "", buyPass: quote.buyPass
  });
}

// A cart edit or a second tap can finish before an earlier preview.
async function refreshQuote() {
  if (this._payLock || this._attempt || this._paid) return;
  const { cart, plan, noodleQty = 0, buyPass } = this.data;
  const selected = getSelected();
  const input = vip.quoteInput(cart, plan.channel, noodleQty, buyPass, selected && selected.id);
  const { localTest, usableAddress } = require("./bedAddress");
  if (localTest && this.data.readyKind === "ready") {
    const address = getApp().globalData.address;
    if (!usableAddress(address)) return this.onShow();
    input.addressId = address.addressId;
  }
  this._request = input;
  this.setData({ loading: true, error: "", payTotal: "", couponText: selected ? selected.title : "选券" });
  try {
    const q = await vip.request("/checkout/quote", input);
    if (this._request === input) applyQuote(this, q);
  } catch (e) {
    if (this._request !== input) return;
    if (buyPass && e.code === "MEMBER_ALREADY_ACTIVE") {
      this.setData({ buyPass: false, agreed: false });
      return this.refreshQuote();
    }
    this.setData({ loading: false, quote: null, bill: {}, error: e.message });
  }
}

module.exports = { displayCart, sameCart, refreshQuote, applyQuote };
