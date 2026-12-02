const investmentPath = "investment-ledger.json";
let investmentRecords = [];
let investmentController;

function formatInvestmentNumber(value, digits = 0) {
  return new Intl.NumberFormat("ko-KR", { maximumFractionDigits: digits }).format(value);
}

function formatInvestmentWon(value) {
  return `₩${formatInvestmentNumber(value)}`;
}

function notifyInvestment(message) {
  const toast = document.querySelector("#investment-toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.setTimeout(() => toast.classList.remove("show"), 2400);
}

function normalizeInvestmentLedger(raw) {
  if (!raw || !Array.isArray(raw.records)) throw new Error("투자 장부 파일 형식이 올바르지 않습니다.");
  return { records: raw.records };
}

function renderInvestmentLedger() {
  const dollarBalance = investmentRecords.reduce((sum, record) => sum + Number(record.dollar || 0), 0);
  const exchangeBalance = investmentRecords.reduce((sum, record) => sum + Number(record.exchange || 0), 0);
  const investedTotal = investmentRecords.reduce((sum, record) => sum + Number(record.invested || 0), 0);
  const selectedMonth = document.querySelector("#investment-month").value;
  const query = document.querySelector("#investment-search").value.trim().toLocaleLowerCase("ko-KR");
  const visible = [...investmentRecords]
    .filter((record) => !selectedMonth || record.date.startsWith(selectedMonth))
    .filter((record) => !query || `${record.note} ${record.date}`.toLocaleLowerCase("ko-KR").includes(query))
    .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt - left.createdAt);

  document.querySelector("#total-dollar").textContent = `${dollarBalance < 0 ? "-" : ""}$${formatInvestmentNumber(Math.abs(dollarBalance), 2)}`;
  document.querySelector("#total-exchanged").textContent = formatInvestmentWon(exchangeBalance);
  document.querySelector("#total-invested").textContent = formatInvestmentWon(investedTotal);
  document.querySelector("#investment-count").textContent = formatInvestmentNumber(visible.length);
  document.querySelector("#investment-empty").classList.toggle("hidden", visible.length > 0);

  const tableBody = document.querySelector("#investment-body");
  tableBody.replaceChildren();
  visible.forEach((record) => {
    const row = document.createElement("tr");
    row.innerHTML = `<td></td><td></td><td></td><td class="align-right"></td><td class="align-right"></td><td class="align-right"></td><td><div class="row-actions"><button type="button">삭제</button></div></td>`;
    row.children[0].textContent = record.date.replaceAll("-", ".");
    row.children[1].textContent = record.dollar ? `${record.dollar < 0 ? "-" : ""}$${formatInvestmentNumber(Math.abs(record.dollar), 2)}` : "";
    row.children[2].textContent = record.note || "";
    row.children[3].textContent = record.exchange ? formatInvestmentWon(record.exchange) : "";
    row.children[4].textContent = record.rate ? formatInvestmentNumber(record.rate, 2) : "";
    row.children[5].textContent = record.invested ? formatInvestmentWon(record.invested) : "";
    row.querySelector("button").addEventListener("click", async () => {
      if (!window.confirm("이 투자 기록을 삭제하고 GitHub 장부에 저장할까요?")) return;
      await investmentController.commitMutation((draft) => {
        draft.records = draft.records.filter((item) => item.id !== record.id);
        return draft;
      }, { message: `Delete investment: ${record.id}` });
    });
    tableBody.append(row);
  });
}

function applyInvestmentLedger(next) {
  investmentRecords = normalizeInvestmentLedger(next).records;
  renderInvestmentLedger();
}

function parseInvestmentNumber(value, integer = false) {
  const normalized = String(value ?? "").trim().replace(/[₩$\s,]/g, "");
  if (!normalized) return 0;
  const number = Number(normalized);
  if (!Number.isFinite(number) || (integer && !Number.isSafeInteger(number))) throw new Error(`숫자를 확인해 주세요: ${value}`);
  return number;
}

function parseInvestmentBackup(text) {
  const rows = window.GitHubLedgerSync.parseCsv(text);
  if (!rows.length) throw new Error("CSV 파일이 비어 있습니다.");
  const headers = rows[0].map((cell) => cell.trim().replace(/^\uFEFF/, ""));
  const indexes = {
    date: headers.indexOf("날짜"),
    dollar: headers.indexOf("받은 달러"),
    note: headers.indexOf("비고"),
    exchange: headers.indexOf("환전 금액"),
    rate: headers.indexOf("환율"),
    invested: headers.indexOf("투자 금액"),
  };
  if (Object.values(indexes).some((index) => index < 0)) throw new Error("투자 백업 CSV의 열 제목을 확인해 주세요.");
  return rows.slice(1).map((cells, index) => {
    const date = String(cells[indexes.date] || "").trim().replaceAll(".", "-");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${index + 2}행의 날짜를 확인해 주세요.`);
    return {
      id: crypto.randomUUID(),
      date,
      dollar: parseInvestmentNumber(cells[indexes.dollar]),
      note: String(cells[indexes.note] || "").trim(),
      exchange: parseInvestmentNumber(cells[indexes.exchange], true),
      rate: parseInvestmentNumber(cells[indexes.rate]),
      invested: parseInvestmentNumber(cells[indexes.invested], true),
      createdAt: Date.now() - index,
    };
  });
}

function exportInvestmentCsv() {
  const rows = [["날짜", "받은 달러", "비고", "환전 금액", "환율", "투자 금액"]];
  [...investmentRecords].sort((a, b) => a.date.localeCompare(b.date)).forEach((record) => {
    rows.push([record.date, String(record.dollar || 0), record.note || "", String(record.exchange || 0), String(record.rate || 0), String(record.invested || 0)]);
  });
  const csv = `\uFEFF${rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `investment-ledger-backup-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

async function restoreInvestmentCsv(file) {
  if (!window.GitHubLedgerSync.hasToken()) {
    notifyInvestment("먼저 GitHub 토큰을 연결해야 CSV 복원 결과를 저장할 수 있습니다.");
    investmentController.openDialog();
    return;
  }
  try {
    const restoredRecords = parseInvestmentBackup(await file.text());
    if (!window.confirm(`${restoredRecords.length.toLocaleString("ko-KR")}건으로 현재 투자 장부 전체를 덮어쓸까요?`)) return;
    await investmentController.commitMutation(() => ({ records: restoredRecords }), {
      message: `Restore investment ledger from CSV (${restoredRecords.length} rows)`,
    });
  } catch (error) {
    notifyInvestment(error.message || "CSV 복원에 실패했습니다.");
  }
}

function updateInvestmentFields() {
  const type = document.querySelector("#investment-type").value;
  document.querySelector("#dollar-field").classList.toggle("hidden", type !== "dollar");
  document.querySelector("#exchange-field").classList.toggle("hidden", type !== "exchange");
  document.querySelector("#rate-field").classList.toggle("hidden", type !== "exchange");
  document.querySelector("#invest-field").classList.toggle("hidden", type !== "invest");
  document.querySelector("#dollar-label").innerHTML = type === "exchange" ? "환전할 달러 <b>*</b>" : "받은 달러 <b>*</b>";
  document.querySelector("#investment-dollar").required = type === "dollar";
  document.querySelector("#investment-exchange").required = type === "exchange";
  document.querySelector("#investment-rate").required = type === "exchange";
  document.querySelector("#investment-invest").required = type === "invest";
}

const dateInput = document.querySelector("#investment-date");
const now = new Date();
dateInput.value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

document.querySelector("#investment-type").addEventListener("change", updateInvestmentFields);
document.querySelector("#investment-search").addEventListener("input", renderInvestmentLedger);
document.querySelector("#investment-month").addEventListener("input", renderInvestmentLedger);
document.querySelector("#investment-export").addEventListener("click", exportInvestmentCsv);
document.querySelector("#investment-restore-button").addEventListener("click", () => document.querySelector("#investment-restore-file").click());
document.querySelector("#investment-restore-file").addEventListener("change", async (event) => {
  const [file] = event.target.files || [];
  if (file) await restoreInvestmentCsv(file);
  event.target.value = "";
});
document.querySelector("#today-label").textContent = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(new Date());
updateInvestmentFields();

const investmentForm = document.querySelector("#investment-form");
investmentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!investmentForm.reportValidity()) return;
  const type = document.querySelector("#investment-type").value;
  const date = dateInput.value;
  const exchangeDollar = type === "exchange" ? Number(document.querySelector("#investment-exchange").value) : 0;
  const exchangeRate = type === "exchange" ? Number(document.querySelector("#investment-rate").value) : 0;
  const exchangeWon = type === "exchange" ? Math.round(exchangeDollar * exchangeRate) : 0;
  const investWon = type === "invest" ? Number(document.querySelector("#investment-invest").value) : 0;
  const dollarBalance = investmentRecords.reduce((sum, record) => sum + Number(record.dollar || 0), 0);
  const exchangeBalance = investmentRecords.reduce((sum, record) => sum + Number(record.exchange || 0), 0);
  if (type === "exchange" && exchangeDollar > dollarBalance) return window.alert("달러 잔액보다 많이 환전할 수 없습니다.");
  if (type === "invest" && investWon > exchangeBalance) return window.alert("환전된 원화 잔액보다 많이 투자할 수 없습니다.");
  const result = await investmentController.commitMutation((draft) => {
    draft.records.push({
      id: crypto.randomUUID(),
      date,
      dollar: type === "dollar" ? Number(document.querySelector("#investment-dollar").value) : type === "exchange" ? -exchangeDollar : 0,
      note: document.querySelector("#investment-note").value.trim(),
      exchange: type === "exchange" ? exchangeWon : type === "invest" ? -investWon : 0,
      rate: exchangeRate,
      invested: investWon,
      createdAt: Date.now(),
    });
  }, { message: `Add investment ${type} ${date}` });
  if (!result.synced) return;
  investmentForm.reset();
  const resetNow = new Date();
  dateInput.value = new Date(resetNow.getTime() - resetNow.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  document.querySelector("#investment-type").value = "dollar";
  updateInvestmentFields();
});

investmentController = window.GitHubLedgerSync.createController({
  path: investmentPath,
  getLocalState: () => ({ records: investmentRecords }),
  applyRemoteState: (ledger) => {
    if (!ledger || !Array.isArray(ledger.records)) throw new Error("투자 장부 JSON 형식이 올바르지 않습니다.");
    investmentRecords = ledger.records;
    renderInvestmentLedger();
  },
  onToast: notifyInvestment,
});

async function initializeInvestmentSync() {
  const remote = await investmentController.pull({ silent: true });
  if (remote) return;
  try {
    const response = await fetch("investment-seed.json", { cache: "no-store" });
    if (!response.ok) throw new Error("투자 기본 장부를 읽지 못했습니다.");
    investmentRecords = await response.json();
    renderInvestmentLedger();
    if (window.GitHubLedgerSync.hasToken()) {
      await investmentController.pushCurrentState({ message: "Initialize public investment ledger" });
    }
  } catch (error) {
    console.error("투자 장부 초기화에 실패했습니다.", error);
    notifyInvestment("GitHub 투자 장부를 불러오지 못했습니다.");
  }
}

initializeInvestmentSync();
