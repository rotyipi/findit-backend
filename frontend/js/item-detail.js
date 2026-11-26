const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `http://${API_HOST}:8000`;

const urlParams = new URLSearchParams(window.location.search);
const targetId = urlParams.get("publicId") || "FOUND-20261110-0003";

const STATUS_LABELS = {
  ACTIVE: "有効 (未解決)",
  RESOLVED: "解決済み (返却済み)",
  CLOSED: "公開終了"
};

function getAuthHeaders(includeJson = false) {
  const headers = {};
  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }
  try {
    const auth = JSON.parse(localStorage.getItem("findit_auth_user") || "null");
    if (auth && auth.accessToken) {
      headers["Authorization"] = `Bearer ${auth.accessToken}`;
    }
  } catch (_) {}
  return headers;
}

async function fetchItemDetail() {
  const detailContainer = document.getElementById("detail-content");

  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/items/${encodeURIComponent(targetId)}`, {
      headers: getAuthHeaders(false)
    });

    if (!response.ok) {
      throw new Error(`詳細取得エラー (${response.status})`);
    }

    const item = await response.json();
    renderItemDetail(item);

    if (item.status) {
      document.getElementById("status-select").value = item.status;
    }
  } catch (error) {
    console.error("詳細取得エラー:", error);
    detailContainer.innerHTML = `
      <p class="msg-error">対象ID（${escapeHtml(targetId)}）の詳細情報を取得できませんでした。</p>
    `;
  }
}

function renderItemDetail(item) {
  const detailContainer = document.getElementById("detail-content");

  const imageUrl = item.imageUrl && item.imageUrl.startsWith("/")
    ? `${API_BASE_URL}${item.imageUrl}`
    : item.imageUrl;

  const imageHtml = imageUrl
    ? `<img src="${escapeHtml(imageUrl)}" alt="登録画像" class="detail-image">`
    : "";

  const statusText = STATUS_LABELS[item.status] || item.status || "不明";
  const formattedDate = item.eventDatetime
    ? new Date(item.eventDatetime).toLocaleString("ja-JP")
    : "未設定";

  detailContainer.innerHTML = `
    ${imageHtml}
    <table class="detail-table">
      <tr>
        <th>公開ID</th>
        <td>${escapeHtml(item.publicId || targetId)}</td>
      </tr>
      <tr>
        <th>名称</th>
        <td>${escapeHtml(item.name || "名称未設定")}</td>
      </tr>
      <tr>
        <th>カテゴリ</th>
        <td>${escapeHtml(item.category || "-")}</td>
      </tr>
      <tr>
        <th>日時</th>
        <td>${escapeHtml(formattedDate)}</td>
      </tr>
      <tr>
        <th>場所</th>
        <td>${escapeHtml(item.location || "-")}</td>
      </tr>
      <tr>
        <th>説明</th>
        <td>${escapeHtml(item.description || "説明なし")}</td>
      </tr>
      <tr>
        <th>現在のステータス</th>
        <td><span id="current-status-badge" class="status-badge">${escapeHtml(statusText)}</span></td>
      </tr>
    </table>
  `;
}

async function updateStatus() {
  const selectEl = document.getElementById("status-select");
  const btnEl = document.getElementById("update-status-btn");
  const msgDiv = document.getElementById("update-msg");
  const newStatus = selectEl.value;

  msgDiv.textContent = "更新中...";
  msgDiv.className = "msg-loading";
  btnEl.disabled = true;

  try {
    const response = await fetch(`${API_BASE_URL}/api/v1/items/${encodeURIComponent(targetId)}/status`, {
      method: "PATCH",
      headers: getAuthHeaders(true),
      body: JSON.stringify({ status: newStatus })
    });

    if (!response.ok) {
      throw new Error(`更新失敗 (${response.status})`);
    }

    const data = await response.json();
    const updatedLabel = STATUS_LABELS[data.status] || data.status;

    msgDiv.className = "msg-success";
    msgDiv.textContent = `ステータスを「${updatedLabel}」に更新しました。`;

    const badgeEl = document.getElementById("current-status-badge");
    if (badgeEl) {
      badgeEl.textContent = updatedLabel;
    }
  } catch (error) {
    console.error("ステータス更新エラー:", error);
    msgDiv.className = "msg-error";
    msgDiv.textContent = "ステータスの更新に失敗しました。";
  } finally {
    btnEl.disabled = false;
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

document.addEventListener("DOMContentLoaded", () => {
  fetchItemDetail();
  document.getElementById("update-status-btn").addEventListener("click", updateStatus);
});