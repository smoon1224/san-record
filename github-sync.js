(() => {
  const OWNER = "smoon1224";
  const REPO = "san-record";
  const BRANCH = "main";
  const TOKEN_KEY = "san-record-github-token-v1";
  const PULL_THROTTLE_MS = 10000;
  const writeQueues = new Map();

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  }

  function setToken(token) {
    const trimmed = String(token || "").trim();
    if (!trimmed) return;
    sessionStorage.setItem(TOKEN_KEY, trimmed);
  }

  function clearToken() {
    sessionStorage.removeItem(TOKEN_KEY);
  }

  function hasToken() {
    return Boolean(getToken());
  }

  function decodeBase64Utf8(base64) {
    const clean = String(base64 || "").replace(/\s+/g, "");
    const binary = atob(clean);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function encodeBase64Utf8(value) {
    const json = `${JSON.stringify(value, null, 2)}\n`;
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    const chunkSize = 0x8000;
    for (let index = 0; index < bytes.length; index += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    return btoa(binary);
  }

  function buildHeaders(token, withJsonBody = false) {
    const headers = { Accept: "application/vnd.github+json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (withJsonBody) headers["Content-Type"] = "application/json";
    return headers;
  }

  async function fetchFallbackJson(path) {
    const candidates = [
      `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BRANCH}/${path}?ts=${Date.now()}`,
      `${path}?v=${Date.now()}`,
    ];
    for (const url of candidates) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (response.ok) {
          return { ledger: await response.json(), sha: null, source: "fallback" };
        }
      } catch (error) {
        console.warn("Fallback ledger fetch failed:", url, error);
      }
    }
    return null;
  }

  async function decodeContentsResponse(data, token) {
    if (typeof data.content === "string" && data.content.length > 0) {
      return JSON.parse(decodeBase64Utf8(data.content));
    }
    if (data.git_url) {
      const blobResponse = await fetch(data.git_url, {
        headers: buildHeaders(token),
        cache: "no-store",
      });
      if (!blobResponse.ok) {
        throw new Error(`GitHub 장부 데이터를 읽지 못했습니다. (${blobResponse.status})`);
      }
      const blob = await blobResponse.json();
      return JSON.parse(decodeBase64Utf8(blob.content));
    }
    throw new Error("GitHub 장부 응답 형식을 해석하지 못했습니다.");
  }

  async function readLedger(path) {
    const token = getToken();
    const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}?ref=${BRANCH}&ts=${Date.now()}`;
    try {
      const response = await fetch(url, {
        headers: buildHeaders(token),
        cache: "no-store",
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        if (!token && (response.status === 403 || response.status === 429)) {
          return await fetchFallbackJson(path);
        }
        if (response.status === 401) {
          throw new Error("GitHub 토큰이 유효하지 않습니다.");
        }
        throw new Error(`GitHub 장부를 읽지 못했습니다. (${response.status})`);
      }
      const data = await response.json();
      const ledger = await decodeContentsResponse(data, token);
      return { ledger, sha: data.sha || null, source: "github" };
    } catch (error) {
      const fallback = await fetchFallbackJson(path);
      if (fallback) return fallback;
      throw error;
    }
  }

  async function verifyToken(token) {
    const trimmed = String(token || "").trim();
    if (!trimmed) throw new Error("GitHub 토큰을 입력해 주세요.");
    const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}`, {
      headers: buildHeaders(trimmed),
      cache: "no-store",
    });
    if (response.status === 401) {
      throw new Error("토큰이 올바르지 않거나 만료되었습니다.");
    }
    if (response.status === 403 || response.status === 404) {
      throw new Error("저장소 접근 권한이 없습니다. san-record Contents 권한을 확인해 주세요.");
    }
    if (!response.ok) {
      throw new Error(`GitHub 인증 확인에 실패했습니다. (${response.status})`);
    }
    const repo = await response.json();
    if (repo?.permissions && repo.permissions.push === false) {
      throw new Error("이 토큰에는 쓰기(Contents: Read and write) 권한이 없습니다.");
    }
    return repo;
  }

  function enqueueWrite(path, task) {
    const previous = writeQueues.get(path) || Promise.resolve();
    const next = previous.then(task, task);
    writeQueues.set(path, next.catch(() => {}));
    return next;
  }

  async function writeLedger(path, ledger, options = {}) {
    return enqueueWrite(path, async () => {
      const token = getToken();
      if (!token) throw new Error("GitHub 저장 토큰이 필요합니다.");

      const readUrl = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}?ref=${BRANCH}&ts=${Date.now()}`;
      const readResponse = await fetch(readUrl, {
        headers: buildHeaders(token),
        cache: "no-store",
      });

      if (readResponse.status === 401) {
        throw new Error("GitHub 토큰이 만료되었거나 유효하지 않습니다.");
      }

      let remoteData = null;
      if (readResponse.ok) {
        remoteData = await readResponse.json();
        if (options.expectedSha && remoteData.sha && remoteData.sha !== options.expectedSha) {
          const remoteLedger = await decodeContentsResponse(remoteData, token);
          const conflictError = new Error("다른 기기에서 먼저 저장된 변경사항이 있습니다.");
          conflictError.code = "CONFLICT";
          conflictError.remote = { ledger: remoteLedger, sha: remoteData.sha };
          throw conflictError;
        }
      } else if (readResponse.status !== 404) {
        throw new Error(`GitHub 기존 파일 확인에 실패했습니다. (${readResponse.status})`);
      }

      const response = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}`, {
        method: "PUT",
        headers: buildHeaders(token, true),
        body: JSON.stringify({
          message: options.message || `Update ${path}`,
          content: encodeBase64Utf8(ledger),
          branch: BRANCH,
          ...(remoteData?.sha ? { sha: remoteData.sha } : {}),
        }),
      });

      if (response.status === 409) {
        const latest = await readLedger(path).catch(() => null);
        const conflictError = new Error("동시 수정 충돌이 발생했습니다.");
        conflictError.code = "CONFLICT";
        conflictError.remote = latest;
        throw conflictError;
      }

      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        if (response.status === 401) throw new Error("GitHub 토큰이 만료되었거나 유효하지 않습니다.");
        if (response.status === 403 || response.status === 404) {
          throw new Error("GitHub 저장 권한(Contents: Read and write)을 확인해 주세요.");
        }
        throw new Error(detail.message || `GitHub 저장에 실패했습니다. (${response.status})`);
      }

      const result = await response.json();
      return { sha: result.content?.sha || null, ledger };
    });
  }

  function cloneValue(value) {
    return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  }

  function parseCsv(text) {
    const source = String(text || "").replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let value = "";
    let quoted = false;

    for (let index = 0; index < source.length; index += 1) {
      const character = source[index];
      if (quoted) {
        if (character === '"' && source[index + 1] === '"') {
          value += '"';
          index += 1;
        } else if (character === '"') {
          quoted = false;
        } else {
          value += character;
        }
      } else if (character === '"') {
        quoted = true;
      } else if (character === ",") {
        row.push(value);
        value = "";
      } else if (character === "\n" || character === "\r") {
        if (character === "\r" && source[index + 1] === "\n") index += 1;
        row.push(value);
        if (row.some((cell) => cell !== "")) rows.push(row);
        row = [];
        value = "";
      } else {
        value += character;
      }
    }
    row.push(value);
    if (row.some((cell) => cell !== "")) rows.push(row);
    if (quoted) throw new Error("CSV의 따옴표 짝이 맞지 않습니다.");
    return rows;
  }

  function createController({ path, storageKey, pendingKey, shaKey, getLocalState, applyRemoteState, onToast }) {
    const syncButton = document.querySelector("#github-sync-button");
    const syncDialog = document.querySelector("#github-sync-dialog");
    const closeDialogButton = document.querySelector("#close-github-sync");
    const syncForm = document.querySelector("#github-sync-form");
    const tokenInput = document.querySelector("#github-token");
    const pullButton = document.querySelector("#github-pull-button");
    const pushButton = document.querySelector("#github-push-button");
    const disconnectButton = document.querySelector("#github-disconnect-button");
    const dialogMessage = document.querySelector("#github-sync-message");
    const storageStatus = document.querySelector("#storage-status");
    const statusDot = document.querySelector(".sidebar-bottom .status-dot");

    let lastSyncedSha = null;
    let pending = false;
    let lastPullAt = 0;
    let currentStatus = hasToken() ? "connected" : "readonly";

    function isPending() {
      return pending;
    }

    function setPending(flag) {
      pending = Boolean(flag);
    }

    function setSyncedSha(sha) {
      lastSyncedSha = sha || null;
    }

    function updateStatusUI(mode, customText = "") {
      currentStatus = mode;
      const tokenExists = hasToken();
      const pending = isPending();

      if (statusDot) {
        statusDot.classList.remove("is-warning", "is-error");
        if (mode === "error") statusDot.classList.add("is-error");
        else if (!tokenExists || pending || mode === "readonly") statusDot.classList.add("is-warning");
      }

      if (storageStatus) {
        if (customText) {
          storageStatus.textContent = customText;
        } else if (mode === "syncing") {
          storageStatus.textContent = "GitHub 동기화 중...";
        } else if (pending) {
          storageStatus.textContent = tokenExists ? "미동기화 변경사항 있음" : "읽기 전용 · 로컬 변경 대기";
        } else if (tokenExists) {
          storageStatus.textContent = "GitHub 동기화 연결됨";
        } else {
          storageStatus.textContent = "GitHub 읽기 전용 (토큰 미연결)";
        }
      }

      if (syncButton) {
        syncButton.classList.toggle("button-sync-pending", pending || !tokenExists);
        if (pending) syncButton.textContent = "GitHub 미저장";
        else if (tokenExists) syncButton.textContent = "GitHub 연결됨";
        else syncButton.textContent = "GitHub 연결";
      }

      if (disconnectButton) {
        disconnectButton.classList.toggle("hidden", !tokenExists);
      }
      if (pushButton) {
        pushButton.classList.toggle("hidden", !tokenExists);
      }
    }

    function setDialogMessage(text) {
      if (dialogMessage) dialogMessage.textContent = text;
    }

    async function pull({ force = false, silent = false } = {}) {
      lastPullAt = Date.now();
      const previousMode = currentStatus;
      updateStatusUI("syncing");
      try {
        const remote = await readLedger(path);
        if (!remote) {
          updateStatusUI(hasToken() ? "connected" : "readonly");
          return null;
        }

        if (isPending() && !force) {
          updateStatusUI(hasToken() ? "connected" : "readonly");
          if (!silent) onToast?.("이 기기에 저장 대기 중인 변경사항이 있습니다.");
          return remote;
        }

        if (remote.sha) setSyncedSha(remote.sha);
        setPending(false);
        applyRemoteState(remote.ledger);
        updateStatusUI(hasToken() ? "connected" : "readonly");
        if (!silent) onToast?.("GitHub에서 최신 장부를 불러왔습니다.");
        return remote;
      } catch (error) {
        console.warn(error);
        updateStatusUI("error", "GitHub 불러오기 실패 (로컬 표시)");
        if (!silent) onToast?.(error.message || "GitHub에서 장부를 불러오지 못했습니다.");
        if (previousMode === "readonly" && !hasToken()) {
          // Keep warning status visible in dialog
          setDialogMessage(error.message || "GitHub 조회에 실패했습니다.");
        }
        return null;
      }
    }

    async function pushCurrentState({ message = `Update ${path}`, expectedSha = lastSyncedSha } = {}) {
      if (!hasToken()) {
        setPending(true);
        updateStatusUI("readonly");
        return { synced: false, reason: "no-token" };
      }

      updateStatusUI("syncing");
      try {
        const current = getLocalState();
        const result = await writeLedger(path, current, { message, expectedSha });
        setSyncedSha(result.sha);
        setPending(false);
        updateStatusUI("connected");
        return { synced: true, sha: result.sha };
      } catch (error) {
        if (error.code === "CONFLICT") throw error;
        console.warn(error);
        setPending(true);
        updateStatusUI("error", "GitHub 저장 실패");
        throw error;
      }
    }

    async function commitMutation(mutator, { message = `Update ${path}` } = {}) {
      if (!hasToken()) {
        onToast?.("GitHub 토큰을 연결해야 장부를 수정할 수 있습니다.");
        openDialog();
        return { changed: false, synced: false, reason: "no-token" };
      }

      const previousState = cloneValue(getLocalState());
      const draft = cloneValue(previousState);
      const next = mutator(draft);
      if (next === false) return { changed: false, synced: false };
      const committedState = next || draft;

      applyRemoteState(committedState);

      try {
        const result = await pushCurrentState({ message, expectedSha: lastSyncedSha });
        return { changed: true, ...result };
      } catch (error) {
        if (error.code === "CONFLICT" && error.remote?.ledger) {
          const remoteBase = cloneValue(error.remote.ledger);
          const merged = mutator(remoteBase);
          if (merged === false) {
            setSyncedSha(error.remote.sha);
            setPending(false);
            applyRemoteState(error.remote.ledger);
            updateStatusUI("connected");
            onToast?.("다른 기기에서 먼저 변경되어 최신 상태로 동기화했습니다.");
            return { changed: false, synced: true, conflicted: true };
          }
          const finalState = merged || remoteBase;
          applyRemoteState(finalState);
          try {
            const retryResult = await writeLedger(path, finalState, {
              message,
              expectedSha: error.remote.sha,
            });
            setSyncedSha(retryResult.sha);
            setPending(false);
            updateStatusUI("connected");
            onToast?.("다른 기기 변경사항과 합쳐서 GitHub에 저장했습니다.");
            return { changed: true, synced: true, merged: true };
          } catch (retryError) {
            console.warn(retryError);
            setPending(true);
            applyRemoteState(error.remote.ledger);
            setPending(false);
            updateStatusUI("error", "GitHub 저장 충돌");
            onToast?.(retryError.message || "GitHub 저장 중 충돌이 발생했습니다.");
            return { changed: true, synced: false, error: retryError };
          }
        }
        applyRemoteState(previousState);
        setPending(false);
        onToast?.(error.message || "GitHub 저장에 실패했습니다. 변경사항은 반영되지 않았습니다.");
        return { changed: true, synced: false, error };
      }
    }

    function openDialog() {
      if (!syncDialog) return;
      if (tokenInput) tokenInput.value = getToken();
      updateStatusUI(hasToken() ? "connected" : "readonly");
      if (hasToken()) {
        setDialogMessage(
          isPending()
            ? "저장 대기 중인 변경사항이 있습니다. '지금 저장' 또는 '최신 불러오기'를 실행해 주세요."
            : "GitHub 동기화가 연결되어 있습니다. 변경 시 자동으로 저장소에 반영됩니다.",
        );
      } else {
        setDialogMessage("GitHub Personal Access Token(Contents: Read and write)을 입력하면 어느 기기에서나 동일하게 저장됩니다.");
      }
      if (!syncDialog.open) syncDialog.showModal();
    }

    syncButton?.addEventListener("click", openDialog);
    closeDialogButton?.addEventListener("click", () => syncDialog?.close());
    syncDialog?.addEventListener("click", (event) => {
      if (event.target === syncDialog) syncDialog.close();
    });

    syncForm?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const rawToken = tokenInput?.value.trim() || "";
      if (!rawToken) return;
      setDialogMessage("GitHub 토큰을 확인하는 중...");
      try {
        await verifyToken(rawToken);
        setToken(rawToken);
        updateStatusUI("connected");

        if (isPending()) {
          const remote = await readLedger(path);
          if (!remote || !lastSyncedSha || remote.sha === lastSyncedSha) {
            await pushCurrentState({ expectedSha: remote?.sha || null });
            onToast?.("GitHub 연결 및 대기 중이던 변경사항 저장을 완료했습니다.");
            syncDialog?.close();
            return;
          }
          setDialogMessage("토큰이 연결되었습니다. 다른 기기의 변경사항이 있어 '최신 불러오기' 또는 '내 기기 데이터 저장'을 선택해 주세요.");
          return;
        }

        await pull({ force: true, silent: true });
        onToast?.("GitHub 동기화가 연결되었습니다.");
        syncDialog?.close();
      } catch (error) {
        setDialogMessage(error.message || "토큰 연결에 실패했습니다.");
      }
    });

    pullButton?.addEventListener("click", async () => {
      if (isPending() && !window.confirm("아직 GitHub에 저장되지 않은 이 기기의 변경사항을 버리고 GitHub 최신 데이터를 불러올까요?")) {
        return;
      }
      setDialogMessage("GitHub에서 최신 데이터를 불러오는 중...");
      const remote = await pull({ force: true, silent: true });
      if (remote) {
        setDialogMessage("최신 데이터를 불러왔습니다.");
        onToast?.("GitHub 최신 데이터를 불러왔습니다.");
        syncDialog?.close();
      }
    });

    pushButton?.addEventListener("click", async () => {
      setDialogMessage("현재 데이터를 GitHub에 저장하는 중...");
      try {
        const result = await pushCurrentState({ expectedSha: null });
        if (result.synced) {
          setDialogMessage("GitHub 저장을 완료했습니다.");
          onToast?.("현재 장부를 GitHub에 저장했습니다.");
          syncDialog?.close();
        }
      } catch (error) {
        setDialogMessage(error.message || "GitHub 저장에 실패했습니다.");
      }
    });

    disconnectButton?.addEventListener("click", () => {
      clearToken();
      if (tokenInput) tokenInput.value = "";
      updateStatusUI("readonly");
      setDialogMessage("이 기기에서 GitHub 토큰 연결을 해제했습니다.");
      onToast?.("GitHub 토큰 연결을 해제했습니다.");
    });

    const handleResumeSync = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastPullAt < PULL_THROTTLE_MS) return;
      pull({ force: false, silent: true });
    };
    document.addEventListener("visibilitychange", handleResumeSync);
    window.addEventListener("focus", handleResumeSync);

    updateStatusUI(hasToken() ? "connected" : "readonly");

    return {
      pull,
      commitMutation,
      pushCurrentState,
      isPending,
      setPending,
      updateStatusUI,
      openDialog,
    };
  }

  window.GitHubLedgerSync = {
    fetchJson: async (path) => {
      const response = await fetch(`${path}?v=${Date.now()}`, { cache: "no-store" });
      if (!response.ok) return null;
      return response.json();
    },
    readLedger,
    writeLedger,
    verifyToken,
    setToken,
    clearToken,
    hasToken,
    getToken,
    createController,
    parseCsv,
  };
})();
