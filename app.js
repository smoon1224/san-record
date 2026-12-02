const PAGE_SIZE_STORAGE_KEY = "san-record-page-size-v1";
const PAGE_SIZES = [20, 50, 100];
const defaultState = {
  shops: ["지마켓", "쿠팡", "네이버쇼핑"].map((name) => ({ id: crypto.randomUUID(), name })),
  cards: ["신한하이", "현대카드", "국민카드"].map((name) => ({ id: crypto.randomUUID(), name })),
  purchases: [],
  imports: [],
};

function normalizeState(raw) {
  if (raw && Array.isArray(raw.shops) && Array.isArray(raw.cards) && Array.isArray(raw.purchases)) {
    return {
      shops: raw.shops,
      cards: raw.cards,
      purchases: raw.purchases,
      imports: Array.isArray(raw.imports) ? raw.imports : [],
    };
  }
  return structuredClone(defaultState);
}

let state = structuredClone(defaultState);
let editingPurchaseId = null;
let managingType = "shops";
let editingListItemId = null;
let toastTimer;
let currentPage = 1;
const storedPageSize = Number(sessionStorage.getItem(PAGE_SIZE_STORAGE_KEY));
let pageSize = PAGE_SIZES.includes(storedPageSize) ? storedPageSize : 20;
let userChangedMonthFilter = false;

const purchaseForm = document.querySelector("#purchase-form");
const shopSelect = document.querySelector("#purchase-shop");
const cardSelect = document.querySelector("#purchase-card");
const purchaseDate = document.querySelector("#purchase-date");
const purchaseAmount = document.querySelector("#purchase-amount");
const purchaseProduct = document.querySelector("#purchase-product");
const recordsBody = document.querySelector("#records-body");
const emptyState = document.querySelector("#empty-state");
const managerDialog = document.querySelector("#manager-dialog");
const managerForm = document.querySelector("#manager-form");
const managerName = document.querySelector("#manager-name");
const managerList = document.querySelector("#manager-list");
const pageSizeSelect = document.querySelector("#page-size");
const pageRange = document.querySelector("#page-range");
const pageNumber = document.querySelector("#page-number");
const previousPageButton = document.querySelector("#previous-page");
const nextPageButton = document.querySelector("#next-page");

function renderAll() {
  renderOptions();
  renderRecords();
  renderSummary();
  if (managerDialog.open) renderManager();
}

function applyState(nextState) {
  state = normalizeState(nextState);
  if (!userChangedMonthFilter && (state.imports.length || state.purchases.length)) {
    document.querySelector("#month-filter").value = "";
  }
  renderAll();
}

const syncController = window.GitHubLedgerSync?.createController({
  path: "purchase-ledger.json",
  getLocalState: () => state,
  applyRemoteState: applyState,
  onToast: (message) => showToast(message),
});

function dateString(date = new Date()) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return localDate.toISOString().slice(0, 10);
}

function formatCurrency(amount) {
  return `₩${new Intl.NumberFormat("ko-KR").format(amount)}`;
}

function formatDate(value) {
  const [year, month, day] = value.split("-");
  return `${year}.${month}.${day}`;
}

function renderOptions() {
  const currentShop = shopSelect.value;
  const currentCard = cardSelect.value;
  const fill = (select, items, previous) => {
    select.replaceChildren(new Option("선택해 주세요", ""));
    items.forEach((item) => select.add(new Option(item.name, item.id)));
    if (items.some((item) => item.id === previous)) select.value = previous;
    select.disabled = items.length === 0;
  };
  fill(shopSelect, state.shops, currentShop);
  fill(cardSelect, state.cards, currentCard);
  document.querySelector("#submit-button").disabled = !state.shops.length || !state.cards.length;
}

function getVisiblePurchases() {
  const query = document.querySelector("#search-input").value.trim().toLocaleLowerCase("ko-KR");
  const selectedMonth = document.querySelector("#month-filter").value;
  return [...state.purchases]
    .filter((purchase) => !selectedMonth || purchase.date.startsWith(selectedMonth))
    .filter((purchase) => {
      if (!query) return true;
      const shopName = state.shops.find((shop) => shop.id === purchase.shopId)?.name ?? "";
      return `${purchase.product} ${shopName}`.toLocaleLowerCase("ko-KR").includes(query);
    })
    .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt - left.createdAt);
}

function renderRecords() {
  const purchases = getVisiblePurchases();
  document.querySelector("#visible-count").textContent = new Intl.NumberFormat("ko-KR").format(purchases.length);
  const pageCount = Math.max(1, Math.ceil(purchases.length / pageSize));
  currentPage = Math.min(currentPage, pageCount);
  const startIndex = (currentPage - 1) * pageSize;
  const pagePurchases = purchases.slice(startIndex, startIndex + pageSize);
  pageRange.textContent = `${purchases.length ? startIndex + 1 : 0}-${Math.min(startIndex + pageSize, purchases.length)} / ${new Intl.NumberFormat("ko-KR").format(purchases.length)}`;
  pageNumber.textContent = `${currentPage} / ${pageCount}`;
  previousPageButton.disabled = currentPage <= 1;
  nextPageButton.disabled = currentPage >= pageCount;
  recordsBody.replaceChildren();
  emptyState.classList.toggle("hidden", purchases.length > 0);
  pagePurchases.forEach((purchase) => {
    const shopName = state.shops.find((shop) => shop.id === purchase.shopId)?.name ?? "삭제된 쇼핑몰";
    const cardName = state.cards.find((card) => card.id === purchase.cardId)?.name ?? "삭제된 구매 수단";
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${formatDate(purchase.date)}</td>
      <td class="product-cell"></td>
      <td><span class="store-label"></span></td>
      <td class="card-label"></td>
      <td class="amount-cell">${formatCurrency(purchase.amount)}</td>
      <td><div class="row-actions"><button type="button" data-action="edit" aria-label="${escapeHtml(purchase.product)} 수정">수정</button><button type="button" data-action="delete" aria-label="${escapeHtml(purchase.product)} 삭제">삭제</button></div></td>`;
    row.querySelector(".product-cell").textContent = purchase.product;
    row.querySelector(".store-label").textContent = shopName;
    row.querySelector(".card-label").textContent = cardName;
    row.querySelector('[data-action="edit"]').addEventListener("click", () => beginPurchaseEdit(purchase));
    row.querySelector('[data-action="delete"]').addEventListener("click", () => deletePurchase(purchase.id));
    recordsBody.append(row);
  });
}

function renderSummary() {
  const currentMonth = dateString().slice(0, 7);
  const currentMonthPurchases = state.purchases.filter((purchase) => purchase.date.startsWith(currentMonth));
  const monthTotal = currentMonthPurchases.reduce((total, purchase) => total + purchase.amount, 0);
  const allTotal = state.purchases.reduce((total, purchase) => total + purchase.amount, 0);
  document.querySelector("#month-total").textContent = formatCurrency(monthTotal);
  document.querySelector("#month-count").innerHTML = `${currentMonthPurchases.length}<span class="value-unit">건</span>`;
  document.querySelector("#all-total").textContent = formatCurrency(allTotal);
  document.querySelector("#all-caption").textContent = `총 ${state.purchases.length}건의 기록`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}

function importLegacyRecordsFromHash() {
  const encodedPayload = window.location.hash.match(/^#import=([A-Za-z0-9_-]+)$/)?.[1];
  if (!encodedPayload) return;

  try {
    const base64 = encodedPayload.replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    if (payload?.type !== "legacy-purchases" || typeof payload.sourceKey !== "string" || !Array.isArray(payload.rows)) {
      throw new Error("가져오기 데이터 형식이 올바르지 않습니다.");
    }
    if (state.imports.includes(payload.sourceKey)) {
      showToast("이 원본 자료는 이미 가져왔습니다.");
      return;
    }

    const rows = payload.rows.map((row) => {
      if (!Array.isArray(row) || row.length !== 5) throw new Error("구매 기록 형식이 올바르지 않습니다.");
      const [date, cardValue, amountValue, productValue, shopValue] = row;
      const amount = Number(String(amountValue).replace(/[^0-9]/g, ""));
      const product = String(productValue).trim();
      const shop = String(shopValue).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(amount) || amount < 1 || !product || !shop) {
        throw new Error("날짜, 금액, 물품명 또는 쇼핑몰이 비어 있는 기록이 있습니다.");
      }
      return { date, card: String(cardValue).trim() || "미지정", amount, product, shop };
    });
    if (!rows.length) throw new Error("가져올 구매 기록이 없습니다.");

    const hasPurchases = state.purchases.length > 0;
    const defaultShopNames = defaultState.shops.map((item) => item.name);
    const defaultCardNames = defaultState.cards.map((item) => item.name);
    const hasCustomShops = state.shops.some((item) => !defaultShopNames.includes(item.name));
    const hasCustomCards = state.cards.some((item) => !defaultCardNames.includes(item.name));
    const shops = hasPurchases || hasCustomShops ? [...state.shops] : [];
    const cards = hasPurchases || hasCustomCards ? [...state.cards] : [];
    const findOrAdd = (items, name) => {
      let item = items.find((candidate) => candidate.name === name);
      if (!item) {
        item = { id: crypto.randomUUID(), name };
        items.push(item);
      }
      return item.id;
    };
    const shopIds = new Map();
    const cardIds = new Map();
    rows.forEach((row) => {
      if (!shopIds.has(row.shop)) shopIds.set(row.shop, findOrAdd(shops, row.shop));
      if (!cardIds.has(row.card)) cardIds.set(row.card, findOrAdd(cards, row.card));
    });

    const importedAt = Date.now();
    state = {
      shops,
      cards,
      purchases: [
        ...state.purchases,
        ...rows.map((row, index) => ({
          id: crypto.randomUUID(),
          date: row.date,
          shopId: shopIds.get(row.shop),
          cardId: cardIds.get(row.card),
          amount: row.amount,
          product: row.product,
          createdAt: importedAt - index,
        })),
      ],
      imports: [...state.imports, payload.sourceKey],
    };
    document.querySelector("#month-filter").value = "";
    showToast(`${rows.length.toLocaleString("ko-KR")}건의 구매 기록을 가져왔습니다.`);
  } catch (error) {
    console.error("구매 기록 가져오기에 실패했습니다.", error);
    showToast("구매 기록을 가져오지 못했습니다. 원본 자료를 확인해 주세요.");
  } finally {
    history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

function resetPurchaseForm() {
  editingPurchaseId = null;
  purchaseForm.reset();
  purchaseDate.value = dateString();
  document.querySelector("#entry-title").textContent = "새 구매 기록";
  document.querySelector("#submit-button").innerHTML = '<span aria-hidden="true">＋</span> 기록 추가';
  document.querySelector("#cancel-edit").classList.add("hidden");
}

function beginPurchaseEdit(purchase) {
  editingPurchaseId = purchase.id;
  purchaseDate.value = purchase.date;
  shopSelect.value = purchase.shopId;
  cardSelect.value = purchase.cardId;
  purchaseAmount.value = purchase.amount;
  purchaseProduct.value = purchase.product;
  document.querySelector("#entry-title").textContent = "구매 기록 수정";
  document.querySelector("#submit-button").innerHTML = "변경 사항 저장";
  document.querySelector("#cancel-edit").classList.remove("hidden");
  document.querySelector(".entry-section").scrollIntoView({ behavior: "smooth", block: "start" });
  purchaseProduct.focus({ preventScroll: true });
}

function commitLedgerChange(mutator, message) {
  if (syncController) {
    return syncController.commitMutation(mutator, { message });
  }
  showToast("GitHub 장부 연결을 사용할 수 없습니다. 새로고침 후 다시 시도해 주세요.");
  return Promise.resolve({ changed: false, synced: false, reason: "controller-unavailable" });
}

async function deletePurchase(id) {
  const purchase = state.purchases.find((item) => item.id === id);
  if (!purchase || !window.confirm(`'${purchase.product}' 기록을 삭제할까요?`)) return;
  if (editingPurchaseId === id) resetPurchaseForm();
  const result = await commitLedgerChange((draft) => {
    draft.purchases = draft.purchases.filter((item) => item.id !== id);
  }, `Delete purchase: ${purchase.product}`);
  if (result.synced) showToast("구매 기록을 삭제하고 GitHub에 저장했습니다.");
}

function openManager(type) {
  managingType = type;
  editingListItemId = null;
  renderManager();
  if (!managerDialog.open) managerDialog.showModal();
}

function renderManager() {
  const isShop = managingType === "shops";
  const items = state[managingType];
  document.querySelector("#manager-title").textContent = isShop ? "쇼핑몰 관리" : "구매 수단 관리";
  document.querySelector("#shop-tab").classList.toggle("active", isShop);
  document.querySelector("#card-tab").classList.toggle("active", !isShop);
  document.querySelector("#shop-tab").setAttribute("aria-selected", String(isShop));
  document.querySelector("#card-tab").setAttribute("aria-selected", String(!isShop));
  managerName.value = editingListItemId ? items.find((item) => item.id === editingListItemId)?.name ?? "" : "";
  managerName.placeholder = isShop ? "쇼핑몰 이름 입력" : "카드 또는 결제 수단 입력";
  document.querySelector("#manager-submit").textContent = editingListItemId ? "저장" : "추가";
  document.querySelector("#manager-hint").textContent = isShop ? "구매 기록에서 선택할 쇼핑몰을 관리합니다." : "구매 기록에서 선택할 카드와 결제 수단을 관리합니다.";
  managerList.replaceChildren();
  items.forEach((item) => {
    const usageCount = state.purchases.filter((purchase) => purchase[isShop ? "shopId" : "cardId"] === item.id).length;
    const listItem = document.createElement("li");
    listItem.className = "manager-item";
    listItem.innerHTML = `<span class="manager-item-name"></span><div class="manager-item-actions"><button type="button" data-action="edit">수정</button><button type="button" data-action="delete">삭제</button></div>`;
    listItem.querySelector(".manager-item-name").textContent = item.name;
    if (usageCount) {
      const usage = document.createElement("small");
      usage.textContent = `${usageCount}건 사용 중`;
      listItem.querySelector(".manager-item-name").append(usage);
    }
    listItem.querySelector('[data-action="edit"]').addEventListener("click", () => {
      editingListItemId = item.id;
      renderManager();
      managerName.focus();
    });
    listItem.querySelector('[data-action="delete"]').addEventListener("click", () => deleteManagedItem(item, isShop));
    managerList.append(listItem);
  });
}

async function deleteManagedItem(item, isShop) {
  const property = isShop ? "shopId" : "cardId";
  if (state.purchases.some((purchase) => purchase[property] === item.id)) {
    showToast("구매 기록에서 사용 중인 항목은 삭제할 수 없습니다.");
    return;
  }
  const type = managingType;
  if (editingListItemId === item.id) editingListItemId = null;
  const result = await commitLedgerChange((draft) => {
    if (draft.purchases.some((purchase) => purchase[property] === item.id)) {
      showToast("구매 기록에서 사용 중인 항목은 삭제할 수 없습니다.");
      return false;
    }
    draft[type] = draft[type].filter((candidate) => candidate.id !== item.id);
    return draft;
  }, `Delete ${type} item: ${item.name}`);
  if (!result.changed) return;
  renderManager();
  if (result.synced) showToast("목록을 삭제해 GitHub에 저장했습니다.");
}

function exportCsv() {
  const purchases = [...state.purchases].sort((left, right) => right.date.localeCompare(left.date));
  if (!purchases.length) {
    showToast("내보낼 구매 기록이 없습니다.");
    return;
  }
  const rows = [["구매 날짜", "구매한 물품", "쇼핑몰", "구매 수단", "금액"]];
  purchases.forEach((purchase) => rows.push([
    purchase.date,
    purchase.product,
    state.shops.find((shop) => shop.id === purchase.shopId)?.name ?? "삭제된 쇼핑몰",
    state.cards.find((card) => card.id === purchase.cardId)?.name ?? "삭제된 구매 수단",
    String(purchase.amount),
  ]));
  const csv = `\uFEFF${rows.map((row) => row.map((value) => `"${value.replaceAll('"', '""')}"`).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `purchase-ledger-backup-${dateString()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function parseBackupAmount(value, { integer = true } = {}) {
  const normalized = String(value ?? "").replace(/[₩,$\s]/g, "");
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || (integer && !Number.isSafeInteger(amount))) {
    throw new Error(`금액을 확인할 수 없습니다: ${value}`);
  }
  return amount;
}

function parsePurchaseBackup(csvText) {
  const rows = window.GitHubLedgerSync.parseCsv(csvText);
  if (rows.length < 1) throw new Error("CSV가 비어 있습니다.");
  const headers = rows[0].map((header) => header.trim().replace(/^\uFEFF/, ""));
  const columns = {
    date: headers.indexOf("구매 날짜"),
    product: headers.indexOf("구매한 물품"),
    shop: headers.indexOf("쇼핑몰"),
    card: headers.indexOf("구매 수단"),
    amount: headers.indexOf("금액"),
  };
  if (Object.values(columns).some((index) => index < 0)) {
    throw new Error("구매 백업 CSV 열(날짜, 물품, 쇼핑몰, 구매 수단, 금액)을 확인해 주세요.");
  }

  const shops = [];
  const cards = [];
  const shopIds = new Map();
  const cardIds = new Map();
  const purchases = rows.slice(1).map((cells, index) => {
    const date = String(cells[columns.date] ?? "").trim().replaceAll(".", "-");
    const product = String(cells[columns.product] ?? "").trim();
    const shopName = String(cells[columns.shop] ?? "").trim();
    const cardName = String(cells[columns.card] ?? "").trim();
    const amount = parseBackupAmount(cells[columns.amount]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !product || !shopName || !cardName || amount < 1) {
      throw new Error(`CSV ${index + 2}행의 날짜, 물품, 쇼핑몰, 구매 수단 또는 금액을 확인해 주세요.`);
    }
    if (!shopIds.has(shopName)) {
      const id = crypto.randomUUID();
      shopIds.set(shopName, id);
      shops.push({ id, name: shopName });
    }
    if (!cardIds.has(cardName)) {
      const id = crypto.randomUUID();
      cardIds.set(cardName, id);
      cards.push({ id, name: cardName });
    }
    return {
      id: crypto.randomUUID(),
      date,
      product,
      shopId: shopIds.get(shopName),
      cardId: cardIds.get(cardName),
      amount,
      createdAt: Date.now() - index,
    };
  });
  return { shops, cards, purchases, imports: [] };
}

async function restorePurchaseCsv(file) {
  if (!syncController || !window.GitHubLedgerSync.hasToken()) {
    showToast("먼저 GitHub 토큰을 연결해야 CSV 복원 결과를 저장할 수 있습니다.");
    syncController?.openDialog();
    return;
  }
  try {
    const restored = parsePurchaseBackup(await file.text());
    if (!window.confirm(`${restored.purchases.length.toLocaleString("ko-KR")}건으로 현재 구매 장부 전체를 덮어쓸까요?`)) return;
    const result = await syncController.commitMutation((draft) => Object.assign(draft, restored), {
      message: `Restore purchase ledger from CSV (${restored.purchases.length} rows)`,
    });
    if (result.synced) showToast("CSV 백업으로 장부를 복원해 GitHub에 저장했습니다.");
  } catch (error) {
    showToast(error.message || "CSV 복원에 실패했습니다.");
  }
}

purchaseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!purchaseForm.reportValidity()) return;
  const targetId = editingPurchaseId;
  const wasEditing = Boolean(targetId);
  const purchase = {
    id: targetId ?? crypto.randomUUID(),
    date: purchaseDate.value,
    shopId: shopSelect.value,
    cardId: cardSelect.value,
    amount: Number(purchaseAmount.value),
    product: purchaseProduct.value.trim(),
    createdAt: targetId ? state.purchases.find((item) => item.id === targetId)?.createdAt ?? Date.now() : Date.now(),
  };
  if (!purchase.product || !Number.isSafeInteger(purchase.amount) || purchase.amount < 1) {
    showToast("물품명과 올바른 금액을 입력해 주세요.");
    return;
  }
  currentPage = 1;
  const result = await commitLedgerChange((draft) => {
    if (wasEditing) {
      const exists = draft.purchases.some((item) => item.id === targetId);
      draft.purchases = exists
        ? draft.purchases.map((item) => (item.id === targetId ? purchase : item))
        : [...draft.purchases, purchase];
    } else {
      draft.purchases.push(purchase);
    }
  }, `${wasEditing ? "Update" : "Add"} purchase: ${purchase.product}`);
  if (!result.changed) return;
  resetPurchaseForm();
  if (result.synced) showToast(wasEditing ? "구매 기록을 수정해 GitHub에 저장했습니다." : "구매 기록을 추가해 GitHub에 저장했습니다.");
});

managerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = managerName.value.trim();
  if (!name) return;
  const items = state[managingType];
  const targetId = editingListItemId;
  const type = managingType;
  if (items.some((item) => item.name.toLocaleLowerCase("ko-KR") === name.toLocaleLowerCase("ko-KR") && item.id !== targetId)) {
    showToast("이미 등록된 이름입니다.");
    return;
  }
  const newItemId = targetId ?? crypto.randomUUID();
  editingListItemId = null;
  const result = await commitLedgerChange((draft) => {
    const draftItems = draft[type];
    if (draftItems.some((item) => item.name.toLocaleLowerCase("ko-KR") === name.toLocaleLowerCase("ko-KR") && item.id !== targetId)) {
      return false;
    }
    if (targetId) {
      draft[type] = draftItems.map((item) => (item.id === targetId ? { ...item, name } : item));
    } else {
      draftItems.push({ id: newItemId, name });
    }
    return draft;
  }, `${targetId ? "Update" : "Add"} ${type}: ${name}`);
  if (!result.changed) return;
  renderManager();
  if (result.synced) showToast("목록을 저장하고 GitHub에 동기화했습니다.");
});

document.querySelector("#manage-shops-side").addEventListener("click", () => openManager("shops"));
document.querySelector("#manage-shops-inline").addEventListener("click", () => openManager("shops"));
document.querySelector("#manage-cards-side").addEventListener("click", () => openManager("cards"));
document.querySelector("#manage-cards-inline").addEventListener("click", () => openManager("cards"));
document.querySelector("#shop-tab").addEventListener("click", () => { managingType = "shops"; editingListItemId = null; renderManager(); });
document.querySelector("#card-tab").addEventListener("click", () => { managingType = "cards"; editingListItemId = null; renderManager(); });
document.querySelector("#close-manager").addEventListener("click", () => managerDialog.close());
document.querySelector("#cancel-edit").addEventListener("click", resetPurchaseForm);
document.querySelector("#month-filter").addEventListener("input", () => { userChangedMonthFilter = true; currentPage = 1; renderRecords(); });
document.querySelector("#search-input").addEventListener("input", () => { currentPage = 1; renderRecords(); });
pageSizeSelect.addEventListener("change", () => {
  const selectedSize = Number(pageSizeSelect.value);
  if (!PAGE_SIZES.includes(selectedSize)) return;
  pageSize = selectedSize;
  currentPage = 1;
  sessionStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(pageSize));
  renderRecords();
});
previousPageButton.addEventListener("click", () => {
  if (currentPage <= 1) return;
  currentPage -= 1;
  renderRecords();
});
nextPageButton.addEventListener("click", () => {
  if (currentPage >= Math.ceil(getVisiblePurchases().length / pageSize)) return;
  currentPage += 1;
  renderRecords();
});
document.querySelector("#export-button").addEventListener("click", exportCsv);
const purchaseRestoreInput = document.querySelector("#restore-csv-file");
document.querySelector("#restore-csv-button").addEventListener("click", () => purchaseRestoreInput.click());
purchaseRestoreInput.addEventListener("change", async () => {
  const [file] = purchaseRestoreInput.files || [];
  if (file) await restorePurchaseCsv(file);
  purchaseRestoreInput.value = "";
});
managerDialog.addEventListener("click", (event) => {
  if (event.target === managerDialog) managerDialog.close();
});

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(new Date());
document.querySelector("#month-filter").value = state.imports.length || state.purchases.length ? "" : dateString().slice(0, 7);
pageSizeSelect.value = String(pageSize);
purchaseDate.value = dateString();

const previousImportCount = state.imports.length;
importLegacyRecordsFromHash();
if (state.imports.length > previousImportCount) {
  syncController?.setPending(true);
  syncController?.updateStatusUI(window.GitHubLedgerSync?.hasToken() ? "connected" : "readonly");
}
renderAll();
initializePurchaseSync();

async function initializePurchaseSync() {
  if (syncController) {
    const remote = await syncController.pull({ silent: true });
    if (remote) {
      if (syncController.isPending() && window.GitHubLedgerSync?.hasToken()) {
        await syncController.pushCurrentState({ message: "Sync pending local purchase ledger" }).catch((error) => {
          console.warn(error);
        });
      }
      return;
    }
  }
  await seedLegacyLedgerIfEmpty();
}

async function seedLegacyLedgerIfEmpty() {
  if (state.purchases.length) return;
  try {
    const response = await fetch("legacy-ledger.json", { cache: "no-store" });
    if (!response.ok) throw new Error("기본 장부 파일을 읽지 못했습니다.");
    const seed = await response.json();
    if (!Array.isArray(seed.shops) || !Array.isArray(seed.cards) || !Array.isArray(seed.purchases)) return;
    applyState({
      shops: seed.shops,
      cards: seed.cards,
      purchases: seed.purchases,
      imports: Array.isArray(seed.imports) ? seed.imports : ["legacy-password-seed-v1"],
    });
  } catch (error) {
    console.warn("기본 장부를 불러오지 못했습니다.", error);
  }
}

