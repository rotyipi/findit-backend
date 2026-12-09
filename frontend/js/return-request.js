(() => {
  const RETURN_API_BASE = "https://findit-api-kuar.onrender.com";
  const POLICE_ONLY_CATEGORIES = ["財布", "カード・身分証", "身分証", "鍵", "スマートフォン"];

  const params = new URLSearchParams(window.location.search);
  const publicId =
    params.get("publicId") || params.get("item_id") || params.get("id");
  let activeRequestId = params.get("requestId") ? Number(params.get("requestId")) : null;
  let chatPollingTimer = null;
  let lastRenderedMessageCount = -1;
  let currentItemData = null;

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
      const id = auth.user.userId ?? auth.user.user_id ?? auth.user.id;
      return id !== undefined && id !== null ? Number(id) : null;
    }
    const id = auth.userId ?? auth.user_id ?? auth.id;
    return id !== undefined && id !== null ? Number(id) : null;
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

  function isPoliceOnlyItem(item) {
    if (!item) return false;
    const cat = String(item.category || "");
    const name = String(item.name || "");
    if (POLICE_ONLY_CATEGORIES.includes(cat)) return true;
    return /財布|身分証|免許証|マイナンバー|パスポート|学生証|保険証/.test(cat + name);
  }

  function configureFormForItem(item) {
    const radioGrid = document.querySelector(".radio-grid");
    const locInput = document.getElementById("preferred_location");
    const proofTextarea = document.getElementById("proof_message");
    if (!radioGrid) return;

    if (isPoliceOnlyItem(item)) {
      const stationName = item.police_station
        ? item.police_station
        : "届け出先の交番・警察署（登録者にチャットで確認）";
      const methodValue = item.police_station
        ? `交番・警察署での受け取り（届け出先：${item.police_station}）`
        : "交番・警察署での受け取り";

      radioGrid.innerHTML = `
        <div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:12px 14px;margin-bottom:6px;">
          <p style="margin:0 0 4px;font-size:13px;font-weight:800;color:#b45309;">
            🚔 財布・身分証等の貴重品のため「交番・警察署での受け取り」のみとなります
          </p>
          <p style="margin:0;font-size:13.5px;color:#78350f;">
            届け出先：<strong>${escapeHtml(stationName)}</strong>
          </p>
        </div>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="${escapeHtml(methodValue)}" checked />
          <span>交番・警察署での受け取り（届け出先：${escapeHtml(stationName)}）</span>
        </label>
      `;

      if (locInput) {
        locInput.value = item.police_station || "";
        locInput.placeholder = "例：岡山駅前交番 / 岡山西警察署";
      }
      if (proofTextarea) {
        proofTextarea.placeholder =
          "持ち主であることを確認できる特徴（カードの名義、財布の色・ブランド・傷など）と、交番・警察署へ受け取りに行く予定日を入力してください。";
      }
    } else {
      radioGrid.innerHTML = `
        <label class="radio-card">
          <input type="radio" name="contact_method" value="施設窓口での受け取り" checked />
          <span>施設窓口での受け取り</span>
        </label>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="チャットで相談" />
          <span>チャットで相談</span>
        </label>
      `;
    }
  }

  function showRequestForm() {
    if (chatPollingTimer) {
      clearInterval(chatPollingTimer);
      chatPollingTimer = null;
    }
    const formPanel = document.getElementById("request-form-panel");
    const chatPanel = document.getElementById("coordination-chat-panel");
    if (chatPanel) chatPanel.style.display = "none";
    if (formPanel) formPanel.style.display = "block";
    if (currentItemData) {
      configureFormForItem(currentItemData);
    }
  }

  async function loadTargetItem() {
    const box = document.getElementById("target-item-box");
    const formPanel = document.getElementById("request-form-panel");

    if (!publicId) {
      box.innerHTML = '<p style="color:#dc2626;font-weight:700;">対象アイテムが指定されていません。拾得物検索から選択してください。</p>';
      if (formPanel) formPanel.style.display = "none";
      return;
    }

    try {
      const res = await fetch(`${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const item = await res.json();
      currentItemData = item;

      const loginUserId = getCurrentUserId();
      const ownerId = Number(item.user_id ?? item.userId);
      const isOwner = Boolean(loginUserId && ownerId && loginUserId === ownerId);

      const typeLabel = item.item_type === "LOST" ? "落し物" : "拾得物";
      const dtText = item.event_datetime
        ? new Date(item.event_datetime).toLocaleString("ja-JP")
        : "日時不明";

      const rawImg = item.image_url || item.imageUrl;
      const imgUrl = rawImg && rawImg.startsWith("/") ? `${RETURN_API_BASE}${rawImg}` : rawImg;
      const thumbHtml = imgUrl
        ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(item.name)}" class="target-thumb">`
        : `<div class="target-thumb">画像なし</div>`;

      const stationDisplay = item.police_station
        ? `<p class="target-meta" style="color:#b45309;font-weight:700;">🚔 届け出先の交番・警察署：${escapeHtml(item.police_station)}</p>`
        : isPoliceOnlyItem(item)
          ? `<p class="target-meta" style="color:#b45309;font-weight:700;">🚔 届け出先の交番・警察署：未記載（申請後のチャットで確認できます）</p>`
          : "";

      box.innerHTML = `
        <div class="target-item-flex">
          ${thumbHtml}
          <div>
            <div class="target-badges">
              <span class="badge-blue">${typeLabel}</span>
              <span class="badge-teal">${escapeHtml(item.category)}</span>
            </div>
            <h2 class="target-name">${escapeHtml(item.name)}</h2>
            <p class="target-meta">📍 拾得場所：${escapeHtml(item.location)}</p>
            ${stationDisplay}
            <p class="target-meta">🕒 拾得日時：${escapeHtml(dtText)}</p>
            <p class="target-meta">📝 特徴：${escapeHtml(item.description || "記載なし")}</p>
          </div>
        </div>
      `;

      configureFormForItem(item);

      const forceForm = params.get("form") === "1";

      if (loginUserId && !forceForm) {
        const reqRes = await fetch(
          `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}/return-requests?user_id=${encodeURIComponent(loginUserId)}`
        );
        if (reqRes.ok) {
          const reqList = await reqRes.json();
          const targetReq = activeRequestId
            ? reqList.find((r) => Number(r.request_id) === activeRequestId)
            : reqList.find((r) => r.status !== "REJECTED");

          if (targetReq) {
            activeRequestId = Number(targetReq.request_id);
            showChatBoard(targetReq, isOwner, item);
            return;
          }
        }
      }

      if (isOwner) {
        if (formPanel) formPanel.style.display = "none";
        box.insertAdjacentHTML(
          "beforeend",
          `<p style="margin-top:14px;color:#0284c7;font-size:13px;font-weight:700;">※ご自身が登録したアイテムです。現在届いている返却申請はありません。</p>`
        );
      }
    } catch (err) {
      console.error("対象アイテム取得エラー:", err);
      box.innerHTML = '<p style="color:#dc2626;font-weight:700;">対象アイテムの情報を取得できませんでした。</p>';
    }
  }

  async function updateRequestStatus(newStatus, confirmText) {
    if (confirmText && !confirm(confirmText)) return;
    const userId = getCurrentUserId();
    if (!userId || !activeRequestId) return;

    const res = await fetch(`${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: newStatus, user_id: userId })
    });
    if (res.ok) {
      location.reload();
    } else {
      const err = await res.json().catch(() => ({}));
      alert(err.detail || "ステータスの更新に失敗しました。");
    }
  }

  function showChatBoard(req, isOwner = false, item = null) {
    const formPanel = document.getElementById("request-form-panel");
    const chatPanel = document.getElementById("coordination-chat-panel");
    const summaryBox = document.getElementById("sent-summary-box");

    if (formPanel) formPanel.style.display = "none";
    if (chatPanel) chatPanel.style.display = "block";

    const statusMap = {
      PENDING: "申請受付中（本人確認・受け取り調整中）",
      APPROVED: "承認済み（受け渡し・窓口受け取り調整中）",
      COMPLETED: "返却完了",
      REJECTED: "見送り（特徴不一致のため拒否）"
    };
    const statusLabel = statusMap[req.status] || req.status;

    const methodText = req.contact_method || req.contactMethod || "";
    const isPolicePickup =
      methodText.includes("交番") || methodText.includes("警察署") || isPoliceOnlyItem(item);
    const isFacilityPickup = methodText.includes("施設窓口");
    const isClosedState = req.status === "COMPLETED" || req.status === "REJECTED";

    const policeStationName =
      item?.police_station || req.preferred_location || req.preferredLocation || "未指定（チャットで確認）";

    let guideHtml = "";
    if (req.status !== "REJECTED") {
      if (isPolicePickup) {
        guideHtml = `
          <div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border:1px solid #f59e0b;border-radius:8px;color:#78350f;font-size:12.5px;line-height:1.6;">
            <strong>🚔 交番・警察署での受け取り案内：</strong><br>
            ・届け出先の交番・警察署：<strong>${escapeHtml(policeStationName)}</strong><br>
            1. 登録者からチャットで<strong>遺失物受理番号</strong>（控えている場合）を確認してください。<br>
            2. <strong>本人確認書類（免許証・学生証など）</strong>を持参し、上記窓口で受け取ってください。<br>
            3. 受け取り後、「交番・警察署で受け取り完了にする」を押してください。
          </div>`;
      } else if (isFacilityPickup) {
        guideHtml = `
          <div style="margin-top:10px;padding:10px 12px;background:#f0f9ff;border:1px solid #7dd3fc;border-radius:8px;color:#0c4a6e;font-size:12.5px;line-height:1.6;">
            <strong>🏢 施設窓口での受け取り手順：</strong><br>
            1. チャットで預け先の施設窓口（駅窓口・大学事務局・店舗インフォメーション等）を確認します。<br>
            2. <strong>本人確認書類（学生証・免許証など）</strong>を持参し、窓口で受け取ってください。<br>
            3. 受け取り後、「受け取り完了にする」を押してください。
          </div>`;
      }
    }

    let actionButtonsHtml = "";
    if (!isClosedState) {
      if (isOwner) {
        const approveBtn =
          req.status === "PENDING"
            ? `<button type="button" id="approveReqBtn" style="height:36px;padding:0 16px;background:#0284c7;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                 本人確認OK（承認する）
               </button>`
            : "";

        const completeBtn = `
          <button type="button" id="markCompleteBtn" style="height:36px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
            ${isPolicePickup ? "交番・警察署で受け取り完了にする" : isFacilityPickup ? "施設窓口で受け取り完了にする" : "受け渡し完了にする（解決済みにする）"}
          </button>`;

        const rejectBtn = `
          <button type="button" id="rejectReqBtn" style="height:36px;padding:0 16px;background:#ffffff;color:#dc2626;border:1px solid #fca5a5;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
            見送り（拒否する）
          </button>`;

        actionButtonsHtml = `
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
            ${approveBtn}
            ${completeBtn}
            ${rejectBtn}
          </div>`;
      } else {
        const completeBtn =
          isPolicePickup || isFacilityPickup
            ? `<button type="button" id="markCompleteBtn" style="height:36px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                 ${isPolicePickup ? "交番・警察署で受け取り完了にする" : "施設窓口で受け取り完了にする"}
               </button>`
            : "";

        actionButtonsHtml = `
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
            ${completeBtn}
            <button type="button" id="backToFormBtn" style="height:36px;padding:0 14px;background:#ffffff;color:#475569;border:1px solid #cbd5e1;border-radius:10px;font-size:12.5px;font-weight:700;cursor:pointer;">
              申請フォーム画面を確認する
            </button>
          </div>`;
      }
    }

    const autoDeleteMinutes = item?.auto_delete_minutes || 1440;
    const statusNoticeHtml =
      req.status === "COMPLETED"
        ? `<p style="margin-top:10px;padding:8px 12px;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;color:#166534;font-size:12.5px;font-weight:700;">
             ✅ 受け取り完了済みです。プライバシー保護のため、完了から一定時間（${escapeHtml(autoDeleteMinutes)}分）後にこの投稿と連絡履歴は自動削除されます。
           </p>`
        : req.status === "REJECTED"
          ? `<p style="margin-top:10px;padding:8px 12px;background:#fef2f2;border:1px solid #fca5a5;border-radius:8px;color:#b91c1c;font-size:12.5px;font-weight:700;">
               ❌ この返却申請は特徴が一致しない等の理由により見送り（拒否）となりました。
             </p>`
          : "";

    if (summaryBox) {
      summaryBox.innerHTML = `
        <strong>【返却申請の内容】</strong>（ステータス：${escapeHtml(statusLabel)}）<br>
        ・受け取り方法：${escapeHtml(methodText)}<br>
        ・希望日時／予定日：${escapeHtml(req.preferred_datetime || req.preferredDatetime || "未指定")}<br>
        ・届け出先交番／受け取り場所：${escapeHtml(policeStationName)}<br>
        ・本人確認の特徴：${escapeHtml(req.proof_message || req.message)}
        ${guideHtml}
        ${actionButtonsHtml}
        ${statusNoticeHtml}
      `;

      const approveBtn = document.getElementById("approveReqBtn");
      if (approveBtn) {
        approveBtn.addEventListener("click", () => {
          approveBtn.disabled = true;
          updateRequestStatus("APPROVED", "本人確認の内容を承認し、受け渡し手続きを進めますか？");
        });
      }

      const completeBtn = document.getElementById("markCompleteBtn");
      if (completeBtn) {
        completeBtn.addEventListener("click", () => {
          completeBtn.disabled = true;
          updateRequestStatus("COMPLETED", "受け取りが完了し、このアイテムを「解決済み」にしますか？");
        });
      }

      const rejectBtn = document.getElementById("rejectReqBtn");
      if (rejectBtn) {
        rejectBtn.addEventListener("click", () => {
          rejectBtn.disabled = true;
          updateRequestStatus(
            "REJECTED",
            "特徴が一致しない等の理由でこの返却申請を見送り（拒否）にしますか？"
          );
        });
      }

      const backToFormBtn = document.getElementById("backToFormBtn");
      if (backToFormBtn) {
        backToFormBtn.addEventListener("click", () => {
          showRequestForm();
        });
      }
    }

    fetchChatMessages();

    if (chatPollingTimer) clearInterval(chatPollingTimer);
    chatPollingTimer = setInterval(() => {
      fetchChatMessages(true);
    }, 5000);
  }

  async function fetchChatMessages(isBackground = false) {
    const listEl = document.getElementById("chat-messages-list");
    if (!listEl || !activeRequestId) return;

    const myUserId = getCurrentUserId();

    try {
      const res = await fetch(`${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/messages`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const messages = await res.json();

      if (isBackground && messages.length === lastRenderedMessageCount) {
        return;
      }
      lastRenderedMessageCount = messages.length;

      if (messages.length === 0) {
        listEl.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">まだメッセージはありません。届け出先の交番・受理番号や受け取り予定日などの連絡を送信できます。</p>';
        return;
      }

      listEl.innerHTML = messages
        .map((m) => {
          const isMine = myUserId !== null && Number(m.sender_user_id) === myUserId;
          const timeStr = new Date(m.created_at).toLocaleTimeString("ja-JP", {
            hour: "2-digit",
            minute: "2-digit"
          });
          if (isMine) {
            return `
              <div class="chat-bubble">
                ${escapeHtml(m.message_text)}
                <span class="chat-bubble-time">${escapeHtml(timeStr)}</span>
              </div>
            `;
          }
          return `
            <div style="align-self:flex-start;max-width:82%;background:#ffffff;border:1px solid #e2e8f0;color:#1e293b;padding:10px 14px;border-radius:12px 12px 12px 2px;font-size:14px;line-height:1.5;">
              <span style="display:block;font-size:11px;font-weight:700;color:#0284c7;margin-bottom:2px;">${escapeHtml(m.sender_name)}</span>
              ${escapeHtml(m.message_text)}
              <span style="display:block;font-size:11px;color:#64748b;margin-top:4px;">${escapeHtml(timeStr)}</span>
            </div>
          `;
        })
        .join("");
      listEl.scrollTop = listEl.scrollHeight;
    } catch (err) {
      if (!isBackground) {
        console.error("メッセージ取得エラー:", err);
      }
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    loadTargetItem();

    const form = document.getElementById("returnProcedureForm");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();

        const userId = getCurrentUserId();
        const msgEl = document.getElementById("submit-status-msg");
        const btnEl = document.getElementById("submitRequestBtn");

        if (!userId) {
          msgEl.style.color = "#dc2626";
          msgEl.textContent = "返却手続きを申し込むにはログインが必要です。";
          return;
        }

        const method = form.querySelector('input[name="contact_method"]:checked').value;
        const preferredDatetime = document.getElementById("preferred_datetime").value.trim();
        const preferredLocation = document.getElementById("preferred_location").value.trim();
        const proofMessage = document.getElementById("proof_message").value.trim();

        btnEl.disabled = true;
        btnEl.textContent = "送信中...";
        msgEl.style.color = "#0284c7";
        msgEl.textContent = "返却手続きを送信しています...";

        try {
          const res = await fetch(
            `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}/return-requests`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                requester_user_id: userId,
                contact_method: method,
                preferred_datetime: preferredDatetime,
                preferred_location: preferredLocation,
                message: proofMessage
              })
            }
          );

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.detail || `申請エラー (${res.status})`);
          }

          const created = await res.json();
          activeRequestId = Number(created.request_id);
          lastRenderedMessageCount = -1;
          showChatBoard(created, false, currentItemData);
        } catch (err) {
          console.error(err);
          msgEl.style.color = "#dc2626";
          msgEl.textContent = err.message || "送信に失敗しました。";
          btnEl.disabled = false;
          btnEl.textContent = "返却手続きを申し込む";
        }
      });
    }

    const chatForm = document.getElementById("chatSendForm");
    if (chatForm) {
      chatForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const userId = getCurrentUserId();
        const input = document.getElementById("chatMessageInput");
        const text = input.value.trim();
        if (!text || !activeRequestId || !userId) return;

        input.disabled = true;
        try {
          const res = await fetch(
            `${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/messages`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                sender_user_id: userId,
                message_text: text
              })
            }
          );
          if (res.ok) {
            input.value = "";
            await fetchChatMessages(false);
          }
        } finally {
          input.disabled = false;
          input.focus();
        }
      });
    }
  });
})();