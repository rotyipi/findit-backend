(() => {
  const RETURN_API_HOST = window.location.hostname || "127.0.0.1";
  const RETURN_API_BASE = `https://findit-api-kuar.onrender.com`;
  const VALUABLE_CATEGORIES = ["財布", "スマートフォン", "鍵", "カード・身分証"];

  const params = new URLSearchParams(window.location.search);
  const publicId =
    params.get("publicId") || params.get("item_id") || params.get("id");
  let activeRequestId = params.get("requestId") ? Number(params.get("requestId")) : null;
  let chatPollingTimer = null;
  let lastRenderedMessageCount = -1;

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

  function configureFormForItem(item) {
    const isValuable = VALUABLE_CATEGORIES.includes(item.category);
    const radioGrid = document.querySelector(".radio-grid");
    const locInput = document.getElementById("preferred_location");
    const proofTextarea = document.getElementById("proof_message");

    if (!radioGrid) return;

    if (isValuable) {
      const stationName = item.police_station || "最寄りの交番・警察署（チャットで確認）";
      radioGrid.innerHTML = `
        <div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:12px 14px;margin-bottom:4px;">
          <p style="margin:0 0 4px;font-size:13px;font-weight:800;color:#b45309;">
            🚔 貴重品のため「交番・警察署」での受け取りになります
          </p>
          <p style="margin:0;font-size:13px;color:#78350f;">
            届け出先：<strong>${escapeHtml(stationName)}</strong><br>
            <span style="font-size:12px;">※トラブル防止のため、当事者同士の直接手渡しは選択できません。</span>
          </p>
        </div>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="交番・警察署での受け取り（${escapeHtml(stationName)}）" checked />
          <span>交番・警察署での受け取り（${escapeHtml(stationName)}）</span>
        </label>
      `;
      if (locInput && item.police_station) {
        locInput.value = item.police_station;
      }
      if (proofTextarea) {
        proofTextarea.placeholder =
          "持ち主であることを確認できる特徴や、交番・警察署へ引き取りに行く予定日などを入力してください。";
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

      const policeBadgeHtml = item.police_station
        ? `<p class="target-meta" style="color:#b45309;font-weight:700;">🚔 届け出先交番・警察署：${escapeHtml(item.police_station)}</p>`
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
            ${policeBadgeHtml}
            <p class="target-meta">🕒 拾得日時：${escapeHtml(dtText)}</p>
            <p class="target-meta">📝 特徴：${escapeHtml(item.description || "記載なし")}</p>
          </div>
        </div>
      `;

      configureFormForItem(item);

      if (loginUserId) {
        const reqRes = await fetch(
          `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}/return-requests?user_id=${encodeURIComponent(loginUserId)}`
        );
        if (reqRes.ok) {
          const reqList = await reqRes.json();
          const targetReq = activeRequestId
            ? reqList.find((r) => Number(r.request_id) === activeRequestId)
            : reqList[0];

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
    const isPolicePickup = methodText.includes("交番") || methodText.includes("警察署");
    const isFacilityPickup = methodText.includes("施設窓口");
    const isClosedState = req.status === "COMPLETED" || req.status === "REJECTED";

    let guideHtml = "";
    if (req.status !== "REJECTED") {
      if (isPolicePickup) {
        guideHtml = `
          <div style="margin-top:10px;padding:10px 12px;background:#fffbeb;border:1px solid #f59e0b;border-radius:8px;color:#78350f;font-size:12.5px;line-height:1.6;">
            <strong>🚔 交番・警察署での受け取り手順：</strong><br>
            1. 登録者からチャットで<strong>遺失物受理番号</strong>（控えている場合）を受け取ります。<br>
            2. <strong>本人確認書類（免許証・学生証など）</strong>を持参し、記載の交番・警察署の窓口で受け取ってください。<br>
            3. 受け取り後、チャットで報告して「受け取り完了にする」を押してください。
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

    // 登録者（拾得者）向け：承認 / 見送り / 完了ボタン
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
      } else if (isPolicePickup || isFacilityPickup) {
        // 交番・施設窓口受け取りの場合は申請者（落とし主）側からも完了報告可能
        actionButtonsHtml = `
          <div style="margin-top:12px;">
            <button type="button" id="markCompleteBtn" style="height:36px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
              ${isPolicePickup ? "交番・警察署で受け取り完了にする" : "施設窓口で受け取り完了にする"}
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
        ・受け取り場所／窓口：${escapeHtml(req.preferred_location || req.preferredLocation || "未指定")}<br>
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
    }

    fetchChatMessages();

    // 5秒ごとに最新メッセージを自動取得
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
        listEl.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">まだメッセージはありません。窓口の場所や受け取り予定日などの連絡を送信できます。</p>';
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
          showChatBoard(created, false);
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