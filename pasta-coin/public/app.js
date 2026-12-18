"use strict";
/* Pasta Coin - cliente. Toda la lógica y los datos viven en el servidor. */
const $ = id => document.getElementById(id);
const TZ = "America/Argentina/Buenos_Aires";
const fmt = n => Number(n).toLocaleString("es-AR");
const fdate = t => new Date(t).toLocaleString("es-AR", { timeZone: TZ });
const fday = t => new Date(t).toLocaleDateString("es-AR", { timeZone: TZ });
const esc = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

let me = null;          // respuesta de /api/me
let admin = null;       // respuesta de /api/admin/state
let view = "client";
let busy = false;

async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, {
      method, credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
  } catch { throw new Error("Sin conexión. Revisá tu internet e intentá de nuevo."); }
  let data = {};
  try { data = await r.json(); } catch { /* respuesta vacía */ }
  if (!r.ok) { const e = new Error(data.error || "Error inesperado."); e.status = r.status; throw e; }
  return data;
}

function flash(text, ok) {
  const m = $("msg");
  m.textContent = text;
  m.className = "msg " + (ok ? "ok" : "err");
  clearTimeout(flash.t);
  flash.t = setTimeout(() => m.classList.add("hidden"), 6000);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* Ejecuta una acción evitando toques dobles */
async function run(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); }
  catch (e) {
    flash(e.message, false);
    if (e.status === 401) { me = null; admin = null; await refresh(true); }
  }
  finally { busy = false; }
}

async function refresh(silent) {
  try {
    me = await api("GET", "/api/me");
    admin = view === "admin" ? await api("GET", "/api/admin/state") : null;
  } catch (e) { if (!silent) flash(e.message, false); }
  render();
}

/* ---------- Diálogo ---------- */
let dialogYes = null;
function showDialog(title, html, yesLabel, noLabel, onYes) {
  $("dlgTitle").textContent = title;
  $("dlgBody").innerHTML = html;
  $("dlgYes").textContent = yesLabel;
  $("dlgNo").textContent = noLabel || "";
  $("dlgNo").classList.toggle("hidden", !noLabel);
  $("dlgYes").disabled = false;
  dialogYes = onYes || null;
  $("dialog").classList.remove("hidden");
}
function dialogClose(accepted) {
  $("dialog").classList.add("hidden");
  const cb = dialogYes; dialogYes = null;
  if (accepted && cb) cb();
}

/* ---------- Render ---------- */
function movementsHTML(list) {
  if (!list.length) return '<p class="muted">Todavía no hay movimientos registrados.</p>';
  return list.map(m => {
    const pos = m.delta > 0;
    return `<div class="movement"><div class="row"><strong>${esc(m.type)}</strong>
      <span class="${pos ? "plus" : "minus"}">${pos ? "+" : ""}${fmt(m.delta)} PC</span></div>
      <div class="muted">${esc(m.description)}</div><div class="muted">${esc(fdate(m.at))}</div></div>`;
  }).join("");
}
function itemsHTML(v) {
  if (!v.items || !v.items.length) return "";
  return '<ul class="items">' + v.items.map(i =>
    `<li><span>${i.qty} × ${esc(i.name)}</span><span>$${fmt(i.price * i.qty)}</span></li>`).join("") +
    `<li><strong>Total elegido</strong><strong>$${fmt(v.itemsTotal)}</strong></li></ul>`;
}

function render() {
  $("loading").classList.add("hidden");
  const logged = !!(me && me.customer);
  const isAdminView = view === "admin";
  const adminOn = !!(admin && admin.admin);
  $("clientLogin").classList.toggle("hidden", !(!isAdminView && !logged));
  $("clientView").classList.toggle("hidden", !(!isAdminView && logged));
  $("adminLock").classList.toggle("hidden", !(isAdminView && !adminOn));
  $("adminView").classList.toggle("hidden", !(isAdminView && adminOn));
  $("adminToggle").textContent = isAdminView ? "Volver a mi billetera" : "Acceso del local";
  if (!isAdminView && logged) renderClient();
  if (isAdminView && adminOn) renderAdmin();
}

function renderClient() {
  const c = me.customer, cfg = me.config;
  $("clientName").textContent = c.name;
  $("clientPhone").textContent = "Tel. " + c.phone;
  $("clientBalance").textContent = fmt(c.balance);
  $("howTo").textContent = `Por cada $${fmt(cfg.pointStep)} de compra pagada acumulás ${fmt(cfg.pointsPerStep)} Pasta Coins. Las monedas se acreditan después de confirmar el pago en el local. Los códigos de canje tienen una vigencia de ${cfg.voucherDays} días y se usan una sola vez; si vence sin retirarse, las monedas no se devuelven.`;

  $("rewards").innerHTML = me.rewards.map(r => {
    const enough = c.balance >= r.cost;
    return `<div class="reward"><h3>${esc(r.name)}</h3>
      <div class="muted">${esc(r.description)}</div>
      <div class="cost">🪙 ${fmt(r.cost)} PC</div>
      <div class="muted" style="margin-bottom:10px">Equivale a $${fmt(r.cost / cfg.pointsPerStep * cfg.pointStep)} en compras · válido ${cfg.voucherDays} días</div>
      <button style="width:100%" ${enough ? "" : "disabled"} data-action="redeem" data-id="${esc(r.id)}">${enough ? "Canjear recompensa" : "No tenés suficientes PC"}</button></div>`;
  }).join("");

  const tagText = { pending: "PENDIENTE", expired: "VENCIDO" };
  $("clientVouchers").innerHTML = me.vouchers.length ? me.vouchers.map(v => `
    <div class="voucher"><div class="row"><strong>${esc(v.rewardName)}</strong>
      <span class="tag ${esc(v.status)}">${tagText[v.status] || ""}</span></div>
      <div class="code">${esc(v.code)}</div>${itemsHTML(v)}
      <div class="muted">Canjeado: ${esc(fdate(v.createdAt))}${v.status === "pending" ? " · Vence: " + esc(fday(v.expiresAt)) : ""}</div>
      ${v.minPurchase ? `<div class="muted">Compra mínima: $${fmt(v.minPurchase)}</div>` : ""}</div>`).join("")
    : '<p class="muted">No tenés cupones pendientes.</p>';

  $("clientHistory").innerHTML = movementsHTML(me.movements);
}

function renderAdmin() {
  const s = admin.stats, cfg = admin.config;
  $("customerCount").textContent = s.customers;
  $("pendingCount").textContent = s.pending;
  $("coinsOut").textContent = fmt(s.coinsOut);
  $("liability").textContent = "$" + fmt(s.liability);
  $("deliveredCount").textContent = s.delivered;
  $("deliveredValue").textContent = "$" + fmt(s.deliveredValue);
  $("purchaseHelp").textContent = `${fmt(cfg.pointsPerStep)} PC por cada $${fmt(cfg.pointStep)} pagados completos (ej.: $${fmt(cfg.pointStep * 2.5)} = ${fmt(cfg.pointsPerStep * 2)} PC).`;

  const sel = $("adminCustomer"), prev = sel.value;
  sel.innerHTML = admin.customers.map(c =>
    `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.phone)} · ${fmt(c.balance)} PC</option>`).join("");
  if (admin.customers.some(c => c.id === prev)) sel.value = prev;

  $("pendingList").innerHTML = admin.pending.length ? admin.pending.map(v => `
    <div class="movement"><div class="row"><strong>${esc(v.code)}</strong><span class="muted">${esc(v.rewardName)}</span></div>
    <div class="muted">${esc(v.customerName)} · vence ${esc(fday(v.expiresAt))}${v.minPurchase ? " · compra mín. $" + fmt(v.minPurchase) : ""}</div>
    ${itemsHTML(v)}
    <button class="secondary" style="margin-top:8px" data-action="lookup" data-code="${esc(v.code)}">Ver y entregar</button></div>`).join("")
    : '<p class="muted">No hay canjes pendientes.</p>';

  const n = s.delivered;
  $("deliveredSummary").textContent = n ? `${n} cupón${n === 1 ? "" : "es"} entregado${n === 1 ? "" : "s"} · valor total $${fmt(s.deliveredValue)}` : "";
  $("deliveredList").innerHTML = admin.deliveredList.length ? admin.deliveredList.map(v => `
    <div class="movement"><div class="row"><strong>${esc(v.code)}</strong><span class="plus">$${fmt(v.worth)}</span></div>
    <div class="muted">${esc(v.rewardName)} · ${esc(v.customerName)}</div>${itemsHTML(v)}
    <div class="muted">Entregado: ${esc(fdate(v.usedAt))} · ${fmt(v.cost)} PC</div></div>`).join("")
    : '<p class="muted">Todavía no se entregó ningún cupón.</p>';

  loadAdminHistory();
}

async function loadAdminHistory() {
  const id = $("adminCustomer").value;
  if (!id) { $("adminHistory").innerHTML = movementsHTML([]); return; }
  try {
    const r = await api("GET", "/api/admin/history?customerId=" + encodeURIComponent(id));
    if ($("adminCustomer").value === id) $("adminHistory").innerHTML = movementsHTML(r.movements);
  } catch { /* se informa en la próxima acción */ }
}

/* ---------- Canje con selector de productos ---------- */
let pick = null;
function pickTotal() { return me.products.reduce((a, p) => a + p.price * (pick.qty[p.id] || 0), 0); }

function renderPicker() {
  const body = $("dlgBody"), scroll = body.scrollTop;
  const total = pickTotal(), left = pick.budget - total;
  body.innerHTML = `<div class="budget">Tenés <strong>$${fmt(pick.budget)}</strong> para elegir · Elegido: <strong>$${fmt(total)}</strong> · Te quedan: <strong>$${fmt(left)}</strong></div>` +
    me.products.map(p => {
      const q = pick.qty[p.id] || 0, canAdd = p.price <= left;
      return `<div class="prod ${!canAdd && q === 0 ? "off" : ""}">
        <div class="pname">${esc(p.name)}<div class="pprice">$${fmt(p.price)}</div></div>
        <div class="qty"><button class="secondary" ${q === 0 ? "disabled" : ""} data-action="pick" data-p="${esc(p.id)}" data-d="-1" aria-label="Quitar">−</button>
        <span>${q}</span>
        <button ${canAdd ? "" : "disabled"} data-action="pick" data-p="${esc(p.id)}" data-d="1" aria-label="Agregar">+</button></div></div>`;
    }).join("");
  body.scrollTop = scroll;
  $("dlgYes").disabled = total === 0;
}

function startRedeem(rewardId) {
  const r = me.rewards.find(x => x.id === rewardId);
  if (!r) return;
  showDialog("Confirmar canje", `¿Canjeás <strong>${esc(r.name)}</strong> por <strong>${fmt(r.cost)} PC</strong>?`, "Sí, canjear", "Cancelar", () => {
    if (!r.pick) return run(() => finishRedeem(r.id, null));
    pick = { rewardId: r.id, budget: r.value, qty: {} };
    showDialog("Elegí tus productos", "", "Confirmar selección", "Cancelar", () => {
      const items = Object.keys(pick.qty).filter(id => pick.qty[id] > 0).map(id => ({ id, qty: pick.qty[id] }));
      const rid = pick.rewardId; pick = null;
      run(() => finishRedeem(rid, items));
    });
    renderPicker();
  });
}

async function finishRedeem(rewardId, items) {
  const r = await api("POST", "/api/redeem", { rewardId, items });
  await refresh(true);
  showDialog("¡Canje exitoso!",
    `Se descontaron <strong>${fmt(r.voucher.cost)} PC</strong>. Tu nuevo saldo es <strong>${fmt(r.balance)} PC</strong>.` +
    `<div class="voucher"><div class="muted">${esc(r.voucher.rewardName)}</div><div class="code">${esc(r.voucher.code)}</div>${itemsHTML(r.voucher)}</div>` +
    `<div class="muted">Mostrá este código en el local antes del ${esc(fday(r.voucher.expiresAt))}. También lo ves en "Mis cupones".</div>`,
    "Entendido", null, null);
}

/* ---------- Admin: validar y entregar ---------- */
async function lookupVoucher(codeArg) {
  const code = codeArg || $("voucherCode").value;
  const { voucher: v } = await api("POST", "/api/admin/voucher/lookup", { code });
  showDialog("Canje " + v.code,
    `<div><strong>${esc(v.rewardName)}</strong></div>` +
    `<div class="muted">Cliente: ${esc(v.customerName)} · ${esc(v.customerPhone)}</div>` +
    `<div class="muted">Vence: ${esc(fday(v.expiresAt))}</div>` +
    (v.items && v.items.length
      ? `<div style="margin-top:10px"><strong>Productos a entregar:</strong></div>${itemsHTML(v)}`
      : `<div class="muted" style="margin-top:8px">Beneficio de $${fmt(v.value)}.${v.minPurchase ? " Aplicar solo con compra mínima de $" + fmt(v.minPurchase) + "." : ""}</div>`),
    "Marcar como entregado", "Cerrar", () => run(async () => {
      const r = await api("POST", "/api/admin/voucher/deliver", { code: v.code });
      $("voucherCode").value = "";
      await refresh(true);
      flash(`Entregado: ${r.voucher.rewardName} (${r.voucher.code}).`, true);
    }));
}

/* ---------- Eventos ---------- */
document.addEventListener("click", ev => {
  const el = ev.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const a = el.dataset.action;
  switch (a) {
    case "dlgYes": return dialogClose(true);
    case "dlgNo": pick = null; return dialogClose(false);
    case "pick": {
      const p = me.products.find(x => x.id === el.dataset.p), d = Number(el.dataset.d);
      if (!p || !pick) return;
      const next = (pick.qty[p.id] || 0) + d;
      if (next < 0 || next > 20) return;
      if (d > 0 && pickTotal() + p.price > pick.budget) return;
      pick.qty[p.id] = next; return renderPicker();
    }
    case "redeem": return startRedeem(el.dataset.id);
    case "logout": return run(async () => { await api("POST", "/api/logout"); me = null; await refresh(true); });
    case "refresh": return run(async () => { await refresh(); flash("Saldo actualizado.", true); });
    case "toggleAdmin": return run(async () => { view = view === "admin" ? "client" : "admin"; $("msg").classList.add("hidden"); await refresh(); });
    case "adminLogout": return run(async () => { await api("POST", "/api/admin/logout"); admin = null; await refresh(true); });
    case "purchase": return run(async () => {
      const r = await api("POST", "/api/admin/purchase", { customerId: $("adminCustomer").value, amount: Number($("purchaseAmount").value) });
      $("purchaseAmount").value = "";
      await refresh(true);
      flash(`Compra registrada. Se acreditaron ${fmt(r.points)} Pasta Coins.`, true);
    });
    case "lookup": return run(() => lookupVoucher(el.dataset.code));
    case "resetCustPass": return run(async () => {
      await api("POST", "/api/admin/reset-customer-password", { customerId: $("adminCustomer").value, password: $("custNewPass").value });
      $("custNewPass").value = "";
      flash("Clave del cliente restablecida. Avisale su nueva clave.", true);
    });
    case "changeAdminPass": return run(async () => {
      await api("POST", "/api/admin/password", { password: $("newAdminPass").value });
      $("newAdminPass").value = "";
      flash("Clave de administrador actualizada.", true);
    });
  }
});

$("adminCustomer").addEventListener("change", loadAdminHistory);
$("loginForm").addEventListener("submit", ev => { ev.preventDefault(); run(async () => {
  await api("POST", "/api/login", { phone: $("loginPhone").value, password: $("loginPass").value });
  $("loginPass").value = ""; await refresh(true);
}); });
$("regForm").addEventListener("submit", ev => { ev.preventDefault(); run(async () => {
  await api("POST", "/api/register", { name: $("regName").value, phone: $("regPhone").value, password: $("regPass").value });
  $("regPass").value = ""; await refresh(true);
  flash("¡Billetera creada! Tu saldo inicial es 0 PC.", true);
}); });
$("adminForm").addEventListener("submit", ev => { ev.preventDefault(); run(async () => {
  await api("POST", "/api/admin/login", { password: $("adminPass").value });
  $("adminPass").value = ""; await refresh(true);
}); });
$("voucherCode").addEventListener("keydown", ev => { if (ev.key === "Enter") run(() => lookupVoucher()); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && me && me.customer && !busy && $("dialog").classList.contains("hidden")) refresh(true); });

refresh();
