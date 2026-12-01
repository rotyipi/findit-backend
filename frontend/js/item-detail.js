const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `https://findit-api-kuar.onrender.com`;

const VALUABLE_CATEGORIES = ["財布", "スマートフォン", "鍵", "カード・身分証"];

const urlParams = new URLSearchParams(window.location.search);
const targetId =
  urlParams.get("publicId") ||
  urlParams.get("item_id") ||
  urlParams.get("id") ||
  "FOUND-20261110-0003";

const STATUS_LABELS = {
  ACTIVE: "有効 (未解決)",
  RESOLVED: "解決済み (返却済み)",
  CLOSED: "公開終了"
};

function getAuthData() {
  try {
    return JSON.parse(localStorage.getItem("findit_auth_user") || "null");
  } catch (_) {
    return null;
  }
}

function getCurrentUserId() {
  const auth = getAuthData();
  if (!auth) return null;
  if (auth.user) {
    return Number(auth.user.userId || auth.user.user_id || auth.user.id) || null;
  }
  return Number(auth.userId || auth.user_id || auth.id) || null;
}

function getAuthHeaders(includeJson = false) {
  const headers = {};
  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }
  const auth = getAuthData();
  if (auth && auth.accessToken) {
    headers["Authorization"] = `Bearer ${auth.accessToken}`;
  }
  return headers;
}

async function fetchItemDetail() {
  const detailContainer = document.getElementById("detail-content");
  const ownerSection = document.getElementById("owner-controls-section");
  const returnSection = document.getElementById("return-procedure-section");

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

    // 自分の登録アイテムか他人の登録アイテムかを判定してUIを出し分け
    const loginUserId = getCurrentUserId();
    const itemOwnerId = Number(item.userId || item.user_id);
    const isMyPost = Boolean(loginUserId && itemOwnerId && loginUserId === itemOwnerId);

    if (isMyPost) {
      // ① 自分の投稿 → ステータス更新・削除を表示
      if (ownerSection) ownerSection.style.display = "block";
      if (returnSection) returnSection.style.display = "none";
    } else {
      // ② 他人の投稿 → 削除は非表示にし、返却手続き画面（return-request.html）へのボタンを表示
      if (ownerSection) ownerSection.style.display = "none";
      if (returnSection) {
        returnSection.style.display = "block";
        const resolvedId = item.publicId || item.public_id || targetId;
        const goReturnBtn = document.getElementById("go-return-page-btn");
        const guideText = document.getElementById("return-guide-text");

        if (goReturnBtn) {
          goReturnBtn.href = `return-request.html?publicId=${encodeURIComponent(resolvedId)}`;
        }

        const isValuable = VALUABLE_CATEGORIES.includes(item.category);
        const policeStation = (item.police_station || "").trim();

        if (item.status && item.status !== "ACTIVE") {
          if (goReturnBtn) {
            goReturnBtn.classList.add("disabled");
            goReturnBtn.textContent = "このアイテムは受付を終了しています";
          }
          if (guideText) {
            guideText.textContent = "※すでに解決済み（返却済み）または公開終了となっているため手続きできません。";
          }
        } else if (guideText && (policeStation || isValuable)) {
          const stationText = policeStation ? `「${policeStation}」` : "届け出先の交番・警察署";
          guideText.textContent = `このアイテムは貴重品のため、トラブル防止の観点から${stationText}での受け取りとなります。返却手続き画面から確認・連絡を進めてください。`;
        }
      }
    }
  } catch (error) {
    console.error("詳細取得エラー:", error);
    detailContainer.innerHTML = `
      <p class="msg-error">対象ID（${escapeHtml(targetId)}）の詳細情報を取得できませんでした。</p>
    `;
    if (ownerSection) ownerSection.style.display = "none";
    if (returnSection) returnSection.style.display = "none";
  }
}

function renderItemDetail(item) {
  const detailContainer = document.getElementById("detail-content");

  const rawImg = item.imageUrl || item.image_url;
  const imageUrl = rawImg && rawImg.startsWith("/")
    ? `${API_BASE_URL}${rawImg}`
    : rawImg;

  const imageHtml = imageUrl
    ? `<img src="${escapeHtml(imageUrl)}" alt="登録画像" class="detail-image">`
    : "";

  const statusText = STATUS_LABELS[item.status] || item.status || "不明";
  const rawDate = item.eventDatetime || item.event_datetime;
  const formattedDate = rawDate
    ? new Date(rawDate).toLocaleString("ja-JP")
    : "未設定";

  const isValuable = VALUABLE_CATEGORIES.includes(item.category);
  const policeStation = (item.police_station || "").trim();
  const showPoliceInfo = Boolean(policeStation || (item.item_type === "FOUND" && isValuable));

  const policeNoticeHtml = showPoliceInfo
    ? `
      <div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:12px 14px;margin-bottom:14px;">
        <p style="margin:0 0 4px;font-size:13px;font-weight:800;color:#b45309;">
          🚔 届け出先の交番・警察署（貴重品保管先）
        </p>
        <p style="margin:0;font-size:15px;font-weight:700;color:#78350f;">
          ${escapeHtml(policeStation || "最寄りの交番・警察署（返却手続き画面で確認）")}
        </p>
      </div>
    `
    : "";

  const policeRowHtml = showPoliceInfo
    ? `
      <tr>
        <th>届け出先の交番・警察署</th>
        <td style="color:#b45309;font-weight:700;">${escapeHtml(policeStation || "未入力（返却手続き画面で確認）")}</td>
      </tr>
    `
    : "";

  detailContainer.innerHTML = `
    ${imageHtml}
    ${policeNoticeHtml}
    <table class="detail-table">
      <tr>
        <th>公開ID</th>
        <td>${escapeHtml(item.publicId || item.public_id || targetId)}</td>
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
      ${policeRowHtml}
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

async function deleteItem() {
  const deleteBtn = document.getElementById("delete-item-btn");
  const deleteMsg = document.getElementById("delete-msg");
  const userId = getCurrentUserId();

  const confirmed = window.confirm(
    "この登録内容を本当に削除しますか？\n削除すると一覧やAIマッチング結果からも完全に消去されます。"
  );
  if (!confirmed) return;

  deleteBtn.disabled = true;
  deleteBtn.textContent = "削除中...";
  deleteMsg.className = "msg-loading";
  deleteMsg.textContent = "削除処理を実行しています...";

  try {
    const query = userId ? `?user_id=${encodeURIComponent(userId)}` : "";
    const response = await fetch(
      `${API_BASE_URL}/api/v1/items/${encodeURIComponent(targetId)}${query}`,
      {
        method: "DELETE",
        headers: getAuthHeaders(false)
      }
    );

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.detail || `削除失敗 (${response.status})`);
    }

    deleteMsg.className = "msg-success";
    deleteMsg.textContent = "登録内容を削除しました。登録一覧画面へ移動します...";

    setTimeout(() => {
      window.location.href = "my-items.html";
    }, 600);
  } catch (error) {
    console.error("削除エラー:", error);
    deleteMsg.className = "msg-error";
    deleteMsg.textContent = error.message || "削除に失敗しました。";
    deleteBtn.disabled = false;
    deleteBtn.textContent = "この登録を削除する";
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

  const deleteBtn = document.getElementById("delete-item-btn");
  if (deleteBtn) {
    deleteBtn.addEventListener("click", deleteItem);
  }
});