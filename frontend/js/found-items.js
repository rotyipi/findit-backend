const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `https://findit-api-kuar.onrender.com`;

function getCurrentUserId() {
  try {
    const auth = JSON.parse(localStorage.getItem("findit_auth_user") || "null");
    if (!auth) return null;
    if (auth.user) {
      const id = auth.user.userId ?? auth.user.user_id ?? auth.user.id;
      return id !== undefined && id !== null ? Number(id) : null;
    }
    const id = auth.userId ?? auth.user_id ?? auth.id;
    return id !== undefined && id !== null ? Number(id) : null;
  } catch (_) {
    return null;
  }
}

async function loadFoundItems() {
  const gridEl = document.getElementById("itemsGrid");
  const countEl = document.getElementById("resultsCount");

  const keyword = document.getElementById("keywordInput").value.trim();
  const category = document.getElementById("categorySelect").value;
  const location = document.getElementById("locationInput").value.trim();
  const color = document.getElementById("colorInput").value.trim();
  const loginUserId = getCurrentUserId();

  const params = new URLSearchParams({
    item_type: "FOUND",
    status: "ACTIVE",
  });

  if (keyword) params.append("keyword", keyword);
  if (category && category !== "ALL") params.append("category", category);
  if (location) params.append("location", location);
  if (color) params.append("color", color);
  // バックエンド側でも自分の投稿を除外させる
  if (loginUserId !== null) params.append("exclude_user_id", String(loginUserId));

  gridEl.innerHTML = '<p class="status-message">拾得物を検索しています...</p>';

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/items?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`APIエラー (${res.status})`);
    }

    const data = await res.json();
    const rawItems = data.items || [];

    // フロント側でも念のためログイン中のユーザーの投稿を除外（他人の投稿のみ残す）
    const items = loginUserId !== null
      ? rawItems.filter((item) => {
          const ownerId = item.user_id ?? item.userId;
          return ownerId === undefined || ownerId === null || Number(ownerId) !== loginUserId;
        })
      : rawItems;

    countEl.textContent = `検索結果：${items.length} 件`;

    if (items.length === 0) {
      gridEl.innerHTML =
        '<p class="status-message">条件に一致する他のユーザーの拾得物は見つかりませんでした。</p>';
      return;
    }

    gridEl.innerHTML = items
      .map((item) => {
        const dt = new Date(item.event_datetime).toLocaleString("ja-JP", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });

        const imgHtml = item.image_url
          ? `<img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" />`
          : `<div class="no-image-box">画像なし</div>`;

        const colorTag = item.color
          ? `<span class="tag-color">色: ${escapeHtml(item.color)}</span>`
          : "";

        const descHtml = item.description
          ? `<p class="item-desc">${escapeHtml(item.description)}</p>`
          : `<p class="item-desc">詳細メモなし</p>`;

        const targetId = item.public_id || item.item_id;

        return `
          <article class="item-card">
            <div class="item-thumb-wrap">
              ${imgHtml}
            </div>
            <div class="item-body">
              <div class="item-tags">
                <span class="tag-category">${escapeHtml(item.category)}</span>
                ${colorTag}
              </div>
              <h2 class="item-title">${escapeHtml(item.name)}</h2>
              <p class="item-meta">📍 拾得場所: ${escapeHtml(item.location)}</p>
              <p class="item-meta">🕒 拾得日時: ${dt}</p>
              ${descHtml}
              <div class="item-footer">
                <span class="item-id-label">${escapeHtml(String(targetId))}</span>
                <a href="detail.html?publicId=${encodeURIComponent(targetId)}" class="btn-detail">
                  詳細・返却手続きへ
                </a>
              </div>
            </div>
          </article>
        `;
      })
      .join("");
  } catch (err) {
    console.error(err);
    countEl.textContent = "検索結果：0 件";
    gridEl.innerHTML =
      '<p class="status-message">拾得物データの取得に失敗しました。サーバーが起動しているか確認してください。</p>';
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
  loadFoundItems();

  const searchForm = document.getElementById("searchForm");
  searchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    loadFoundItems();
  });

  const resetBtn = document.getElementById("resetBtn");
  resetBtn.addEventListener("click", () => {
    document.getElementById("keywordInput").value = "";
    document.getElementById("categorySelect").value = "ALL";
    document.getElementById("locationInput").value = "";
    document.getElementById("colorInput").value = "";
    loadFoundItems();
  });
});