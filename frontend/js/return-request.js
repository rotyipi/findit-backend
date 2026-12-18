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

  function getCurrentUserId() {
    if (typeof getLoggedInUserId === "function") {
      return getLoggedInUserId();
    }
    try {
      const auth = JSON.parse(localStorage.getItem("findit_auth_user") || "null");
      if (!auth) return null;
      const u = auth.user ? auth.user : auth;
      const id = u.userId ?? u.user_id ?? u.id;
      return id !== undefined && id !== null ? Number(id) : null;
    } catch {
      return null;
    }
  }

  function getAuthHeaders(includeJson = false) {
    const headers = {};
    if (includeJson) {
      headers["Content-Type"] = "application/json";
    }
    const token = typeof getAccessToken === "function" ? getAccessToken() : null;
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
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

  function buildAiVerifyBadgeHtml(req, isOwner, isChatMethod) {
    if (!isOwner || !isChatMethod) return "";

    const score = req.ai_verify_score;
    const verdict = req.ai_verify_verdict;
    const reason = req.ai_verify_reason;

    if (score === null || score === undefined) {
      if (reason) {
        return `
          <div style="margin:8px 0;padding:8px 12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;color:#475569;font-size:12.5px;">
            <strong>🤖 AI本人確認補助：</strong>${escapeHtml(reason)}
          </div>`;
      }
      return "";
    }

    const numScore = Number(score);
    let bg = "#fffbeb";
    let border = "#fde68a";
    let textColor = "#92400e";
    let badgeText = "要確認";

    if (verdict === "HIGH" || numScore >= 75) {
      bg = "#f0fdf4";
      border = "#86efac";
      textColor = "#166534";
      badgeText = "一致度高";
    } else if (verdict === "LOW" || numScore < 40) {
      bg = "#fef2f2";
      border = "#fca5a5";
      textColor = "#b91c1c";
      badgeText = "不一致の可能性";
    }

    return `
      <div style="margin:8px 0;padding:10px 12px;background:${bg};border:1px solid ${border};border-radius:8px;color:${textColor};font-size:12.5px;line-height:1.5;">
        <div style="font-weight:800;margin-bottom:2px;">
          🤖 AI本人確認補助：${badgeText}（一致度 ${escapeHtml(numScore)}%）
        </div>
        ${reason ? `<div>${escapeHtml(reason)}</div>` : ""}
        <div style="margin-top:4px;font-size:11px;opacity:0.85;">
          ※AIによる参考判定です。最終的な承認・見送りはチャットの内容も含めてご判断ください。
        </div>
      </div>`;
  }

  function bindMethodRadioEvents() {
    const radios = document.querySelectorAll('input[name="contact_method"]');
    const facilityGroup = document.getElementById("facility-location-group");
    const locInput = document.getElementById("preferred_location");
    const proofWrapper = document.getElementById("proof-box-wrapper");
    const proofLabel = document.getElementById("proof-label");
    const proofGuide = document.getElementById("proof-guide-text");
    const proofTextarea = document.getElementById("proof_message");
    const submitBtn = document.getElementById("submitRequestBtn");

    const updateVisibility = () => {
      const checked = document.querySelector('input[name="contact_method"]:checked');
      if (!checked) return;

      const isChatMode = checked.value === "チャットで相談して決める";

      if (facilityGroup) {
        facilityGroup.style.opacity = isChatMode ? "0.65" : "1";
      }
      if (locInput && isChatMode) {
        locInput.placeholder = "チャットで相談して決める場合は空欄でOK";
      } else if (locInput) {
        locInput.placeholder = "例：岡山駅 遺失物窓口 / 大学事務局窓口";
      }

      if (proofWrapper && proofLabel && proofGuide && proofTextarea) {
        if (isChatMode) {
          proofWrapper.style.background = "#f0f9ff";
          proofWrapper.style.borderColor = "#bae6fd";
          proofLabel.style.color = "#0369a1";
          proofLabel.innerHTML =
            '🔐 持ち主しか知り得ない情報（本人確認用の回答・質問事項） <span class="req-badge">必須</span>';
          proofGuide.style.color = "#0c4a6e";
          proofGuide.innerHTML =
            "窓口を通さずチャットで相談して決める場合は、拾得者が真の持ち主か判断できるよう<strong>写真には写っていない本人しか知らない特徴</strong>（待ち受け画面、中身のカード名、落とした正確な時間帯など）を必ず入力してください。";
          proofTextarea.required = true;
          proofTextarea.placeholder =
            "例：待ち受け画面は黒猫の写真です / 中に〇〇銀行のキャッシュカードと学生証が入っています / 12月15日の11時10分頃に本町のコンビニ前で落としました。";
          if (submitBtn) submitBtn.textContent = "本人確認情報を送信して返却を申し込む";
        } else {
          proofWrapper.style.background = "#f8fafc";
          proofWrapper.style.borderColor = "#cbd5e1";
          proofLabel.style.color = "#334155";
          proofLabel.innerHTML =
            '📝 連絡事項・特徴メモ <span class="req-badge" style="background:#e2e8f0;color:#475569;">任意</span>';
          proofGuide.style.color = "#475569";
          proofGuide.innerHTML =
            "※交番・警察署や施設窓口での受け取りの場合、<strong>本人確認は窓口の担当者が行うため入力は任意</strong>です。受け取り予定日や連絡事項があればご記入ください。";
          proofTextarea.required = false;
          proofTextarea.placeholder =
            "例：明日17時頃に窓口へ受け取りに行く予定です。（空欄のままでも申し込めます）";
          if (submitBtn) submitBtn.textContent = "窓口受け取りで返却を申し込む";
        }
      }
    };

    radios.forEach((r) => r.addEventListener("change", updateVisibility));
    updateVisibility();
  }

  function configureFormForItem(item) {
    const radioGrid = document.querySelector(".radio-grid");
    const locInput = document.getElementById("preferred_location");
    if (!radioGrid) return;

    if (isPoliceOnlyItem(item)) {
      const stationName = item.police_station
        ? item.police_station
        : "届け出先の交番・警察署（チャットで確認）";
      const methodValue = item.police_station
        ? `交番・警察署での受け取り（届け出先：${item.police_station}）`
        : "交番・警察署での受け取り";

      radioGrid.innerHTML = `
        <div style="background:#fffbeb;border:1px solid #f59e0b;border-radius:10px;padding:12px 14px;margin-bottom:6px;grid-column:1/-1;">
          <p style="margin:0 0 4px;font-size:13px;font-weight:800;color:#b45309;">
            🚔 貴重品のため「交番・警察署での受け取り」または「チャットで相談して決める」を選択できます
          </p>
          <p style="margin:0;font-size:13px;color:#78350f;">
            届け出先：<strong>${escapeHtml(stationName)}</strong>（窓口受け取りの場合、本人確認は窓口担当者が行います）
          </p>
        </div>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="${escapeHtml(methodValue)}" checked />
          <span>交番・警察署での受け取り</span>
        </label>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="チャットで相談して決める" />
          <span>💬 チャットで相談して決める</span>
        </label>
      `;

      if (locInput && item.police_station) {
        locInput.value = item.police_station;
      }
    } else {
      radioGrid.innerHTML = `
        <label class="radio-card">
          <input type="radio" name="contact_method" value="施設窓口での受け取り" checked />
          <span>🏢 施設窓口での受け取り</span>
        </label>
        <label class="radio-card">
          <input type="radio" name="contact_method" value="チャットで相談して決める" />
          <span>💬 チャットで相談して決める</span>
        </label>
      `;
    }

    bindMethodRadioEvents();
  }

  async function loadTargetItem() {
    const box = document.getElementById("target-item-box");
    const formPanel = document.getElementById("request-form-panel");

    if (!publicId) {
      box.innerHTML = '<p style="color:#dc2626;font-weight:700;">対象アイテムが指定されていません。拾得物検索から選択してください。</p>';
      if (formPanel) formPanel.style.display = "none";
      return;
    }

    const loginUserId = getCurrentUserId();

    try {
      const viewerQuery = loginUserId ? `?viewer_id=${encodeURIComponent(loginUserId)}` : "";
      const res = await fetch(
        `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}${viewerQuery}`,
        { headers: getAuthHeaders(false) }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const item = await res.json();
      currentItemData = item;

      const ownerId = Number(item.user_id ?? item.userId);
      const isOwner = Boolean(loginUserId && ownerId && loginUserId === ownerId);
      const finderName = item.finder_name || item.user_name || "登録ユーザー";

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
        : "";

      const secretDisplay = isOwner && item.secret_note
        ? `<p class="target-meta" style="color:#0369a1;font-weight:700;background:#f0f9ff;padding:6px 10px;border-radius:8px;margin-top:6px;">🔒 あなたが設定した秘密の特徴：${escapeHtml(item.secret_note)}</p>`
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
            <p class="target-meta">👤 拾得者：<strong>${escapeHtml(finderName)}</strong></p>
            <p class="target-meta">📍 場所：${escapeHtml(item.location)}</p>
            ${stationDisplay}
            <p class="target-meta">🕒 日時：${escapeHtml(dtText)}</p>
            <p class="target-meta">📝 公開特徴：${escapeHtml(item.description || "記載なし")}</p>
            ${secretDisplay}
          </div>
        </div>
      `;

      configureFormForItem(item);

      const forceForm = params.get("form") === "1";

      if (loginUserId && !forceForm) {
        const reqRes = await fetch(
          `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}/return-requests?user_id=${encodeURIComponent(loginUserId)}`,
          { headers: getAuthHeaders(false) }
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
      headers: getAuthHeaders(true),
      body: JSON.stringify({ status: newStatus, user_id: userId })
    });
    if (res.ok) {
      location.reload();
    } else {
      const err = await res.json().catch(() => ({}));
      alert(err.detail || "ステータスの更新に失敗しました。");
    }
  }

  async function blockPartner() {
    const userId = getCurrentUserId();
    if (!userId || !activeRequestId) return;

    const reasonInput = window.prompt(
      "相手をブロック・通報しますか？\nブロックするとこの相手とのチャットが即座に停止され、再申請もできなくなります。\n\n通報理由（任意）：",
      "不適切なメッセージ・なりすましの疑い"
    );
    if (reasonInput === null) return;

    try {
      const res = await fetch(`${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/block`, {
        method: "POST",
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          user_id: userId,
          reason: reasonInput.trim() || "ユーザーによるブロック・通報"
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "ブロック処理に失敗しました");
      }

      alert("相手をブロックし、通報を受け付けました。");
      location.reload();
    } catch (err) {
      alert(err.message);
    }
  }

  function showChatBoard(req, isOwner = false, item = null) {
    const formPanel = document.getElementById("request-form-panel");
    const chatPanel = document.getElementById("coordination-chat-panel");
    const summaryBox = document.getElementById("sent-summary-box");
    const chatForm = document.getElementById("chatSendForm");
    const blockBtn = document.getElementById("blockPartnerBtn");

    if (formPanel) formPanel.style.display = "none";
    if (chatPanel) chatPanel.style.display = "block";

    const methodText = req.contact_method || req.contactMethod || "";
    const isChatMethod = methodText.includes("チャット");

    const statusMap = {
      PENDING: isChatMethod
        ? "⏳ 本人確認中（拾得者が持ち主かどうか審査中）"
        : "🏢 窓口受け取り調整中（窓口で身分証提示のうえ受け取り）",
      APPROVED: "✅ 本人確認済み（受け渡し日時・場所を調整中）",
      COMPLETED: "🎉 返却完了",
      REJECTED: "❌ 見送り（本人確認不一致のため拒否）",
      BLOCKED: "🚫 ブロック済み（連絡停止中）"
    };
    const statusLabel = statusMap[req.status] || req.status;

    const isClosedState =
      req.status === "COMPLETED" || req.status === "REJECTED" || req.status === "BLOCKED";

    if (isClosedState) {
      if (chatForm) chatForm.style.display = "none";
      if (blockBtn) blockBtn.style.display = "none";
    } else if (blockBtn) {
      blockBtn.onclick = blockPartner;
    }

    const policeStationName =
      item?.police_station || req.preferred_location || req.preferredLocation || "チャットで相談して決定";

    const aiVerifyBadgeHtml = buildAiVerifyBadgeHtml(req, isOwner, isChatMethod);

    const trustBadgeHtml = isOwner && isChatMethod
      ? req.has_prior_lost_report
        ? `<div style="margin:8px 0;padding:8px 12px;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;color:#166534;font-size:12.5px;font-weight:700;">
             ✅ 信頼度指標：この申請者は拾得物登録より前に同じカテゴリの「落し物（LOST）」を事前登録しています。
           </div>`
        : `<div style="margin:8px 0;padding:8px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;color:#92400e;font-size:12.5px;font-weight:700;">
             ⚠️ 注意：この申請者による事前の紛失届（LOST投稿）は見つかりませんでした。チャットで質問して本当に持ち主か確定してから承認してください。
           </div>`
      : "";

    let actionButtonsHtml = "";
    if (!isClosedState) {
      if (!isChatMethod) {
        // 交番・警察署・施設窓口受け取りの場合：窓口の担当者が本人確認を行うため、すぐに受け取り完了操作が可能
        actionButtonsHtml = `
          <div style="margin-top:12px;padding:12px;background:#f0fdf4;border:1px solid #86efac;border-radius:10px;">
            <p style="margin:0 0 8px;font-size:12.5px;font-weight:700;color:#166534;">
              🏢 窓口受け取りのため、本人確認は窓口の担当者が行います。身分証を持参して窓口で受け取った後、下の完了ボタンを押してください。
            </p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" id="markCompleteBtn" style="height:38px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                🎉 窓口での受け取り・返却完了にする
              </button>
              ${isOwner ? `
                <button type="button" id="rejectReqBtn" style="height:38px;padding:0 16px;background:#ffffff;color:#dc2626;border:1px solid #fca5a5;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                  見送り（キャンセル）
                </button>` : ""}
            </div>
          </div>`;
      } else if (isOwner) {
        // チャット相談（拾得者側）
        if (req.status === "PENDING") {
          actionButtonsHtml = `
            <div style="margin-top:12px;padding:12px;background:#f0f9ff;border:1px solid #7dd3fc;border-radius:10px;">
              <p style="margin:0 0 8px;font-size:12.5px;font-weight:700;color:#0369a1;">
                👇 申請者の「本人確認情報」やチャットでの回答を確認し、持ち主本人と認める場合は承認してください（承認後に受け渡し・完了へ進めます）。
              </p>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" id="approveReqBtn" style="height:38px;padding:0 16px;background:#0284c7;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                  ✅ 本人と認める（承認して受け渡しへ進む）
                </button>
                <button type="button" id="rejectReqBtn" style="height:38px;padding:0 16px;background:#ffffff;color:#dc2626;border:1px solid #fca5a5;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                  ❌ 本人ではない（見送り・拒否する）
                </button>
              </div>
            </div>`;
        } else if (req.status === "APPROVED") {
          actionButtonsHtml = `
            <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" id="markCompleteBtn" style="height:38px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                🎉 受け渡し・返却完了にする
              </button>
            </div>`;
        }
      } else {
        // チャット相談（申請者側）
        if (req.status === "PENDING") {
          actionButtonsHtml = `
            <div style="margin-top:12px;padding:10px 12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;color:#475569;font-size:12.5px;font-weight:600;">
              ⏳ 現在、拾得者があなたの本人確認情報（持ち主しか知らない特徴）を確認しています。追加の質問がチャットに届く場合があります。
            </div>`;
        } else if (req.status === "APPROVED") {
          actionButtonsHtml = `
            <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <button type="button" id="markCompleteBtn" style="height:38px;padding:0 16px;background:#0d9488;color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">
                🎉 受け取り完了にする
              </button>
              <span style="font-size:12px;color:#0f766e;font-weight:700;">※拾得者により本人確認が承認されました！非対面（コインロッカー・着払い等）の受け渡し方法をご相談ください。</span>
            </div>`;
        }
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
               ❌ この返却申請は見送り（拒否）となりました（再申請不可）。
             </p>`
          : req.status === "BLOCKED"
            ? `<p style="margin-top:10px;padding:8px 12px;background:#fef2f2;border:1px solid #fca5a5;border-radius:8px;color:#b91c1c;font-size:12.5px;font-weight:700;">
                 🚫 このやりとりはブロック・通報されたため停止されています。
               </p>`
            : "";

    const proofTitle = isChatMethod ? "🔐 本人確認用の回答（持ち主しか知らない情報）" : "📝 連絡事項・メモ";

    if (summaryBox) {
      summaryBox.innerHTML = `
        <strong>【返却申請の内容】</strong>（ステータス：${escapeHtml(statusLabel)}）<br>
        ・受け取り方法：<strong>${escapeHtml(methodText)}</strong><br>
        ・希望日時／予定日：${escapeHtml(req.preferred_datetime || req.preferredDatetime || "未指定")}<br>
        ・施設窓口／受け渡し候補：${escapeHtml(policeStationName)}<br>
        ・${proofTitle}：<span style="background:#fef9c3;padding:2px 6px;border-radius:4px;font-weight:700;">${escapeHtml(req.proof_message || req.message)}</span>
        ${aiVerifyBadgeHtml}
        ${trustBadgeHtml}
        ${actionButtonsHtml}
        ${statusNoticeHtml}
      `;

      const approveBtn = document.getElementById("approveReqBtn");
      if (approveBtn) {
        approveBtn.addEventListener("click", () => {
          approveBtn.disabled = true;
          updateRequestStatus("APPROVED", "申請者を「真の持ち主（本人）」と認めて承認し、受け渡し手続きへ進めますか？");
        });
      }

      const completeBtn = document.getElementById("markCompleteBtn");
      if (completeBtn) {
        completeBtn.addEventListener("click", () => {
          completeBtn.disabled = true;
          updateRequestStatus("COMPLETED", "受け渡し・受け取りが完了し、このアイテムを「解決済み」にしますか？");
        });
      }

      const rejectBtn = document.getElementById("rejectReqBtn");
      if (rejectBtn) {
        rejectBtn.addEventListener("click", () => {
          rejectBtn.disabled = true;
          updateRequestStatus(
            "REJECTED",
            "この返却申請を見送り（拒否）にしますか？（相手は再申請できなくなります）"
          );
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
      const res = await fetch(
        `${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/messages`,
        { headers: getAuthHeaders(false) }
      );
      if (res.status === 403) {
        listEl.innerHTML = '<p style="font-size:13px;color:#dc2626;font-weight:700;margin:0;">⛔ アクセス権限がありません（このチャットは拾得者と返還申請者の当事者2人のみ閲覧できます）。</p>';
        if (chatPollingTimer) clearInterval(chatPollingTimer);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const messages = await res.json();

      if (isBackground && messages.length === lastRenderedMessageCount) {
        return;
      }
      lastRenderedMessageCount = messages.length;

      if (messages.length === 0) {
        listEl.innerHTML = '<p style="font-size:13px;color:#64748b;margin:0;">まだメッセージはありません。預け先窓口や受理番号の共有、コインロッカー・着払い等の相談を送信できます。</p>';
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
        const isChatMode = method === "チャットで相談して決める";

        if (isChatMode && !proofMessage) {
          msgEl.style.color = "#dc2626";
          msgEl.textContent = "「チャットで相談して決める」場合は、持ち主しか知り得ない情報（本人確認用の特徴）の入力が必要です。";
          return;
        }

        btnEl.disabled = true;
        btnEl.textContent = "送信中...";
        msgEl.style.color = "#0284c7";
        msgEl.textContent = "申請を送信しています...";

        try {
          const res = await fetch(
            `${RETURN_API_BASE}/api/v1/items/${encodeURIComponent(publicId)}/return-requests`,
            {
              method: "POST",
              headers: getAuthHeaders(true),
              body: JSON.stringify({
                requester_user_id: userId,
                contact_method: method,
                preferred_datetime: preferredDatetime,
                preferred_location: preferredLocation,
                message: proofMessage || "窓口にて身分証提示・特徴確認のうえ受け取ります。"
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
          btnEl.textContent = isChatMode ? "本人確認情報を送信して返却を申し込む" : "窓口受け取りで返却を申し込む";
        }
      });
    }

    const chatForm = document.getElementById("chatSendForm");
    if (chatForm) {
      chatForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const userId = getCurrentUserId();
        const input = document.getElementById("chatMessageInput");
        const sendBtn = document.getElementById("chatSendBtn");
        const alertBox = document.getElementById("chat-moderation-alert");
        const text = input.value.trim();
        if (!text || !activeRequestId || !userId) return;

        if (alertBox) {
          alertBox.style.display = "none";
          alertBox.textContent = "";
        }

        input.disabled = true;
        if (sendBtn) sendBtn.disabled = true;

        try {
          const res = await fetch(
            `${RETURN_API_BASE}/api/v1/return-requests/${activeRequestId}/messages`,
            {
              method: "POST",
              headers: getAuthHeaders(true),
              body: JSON.stringify({
                sender_user_id: userId,
                message_text: text
              })
            }
          );

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            const reason = errData.detail || "メッセージの送信がブロックされました。";
            if (alertBox) {
              alertBox.textContent = `⚠️ ${reason}`;
              alertBox.style.display = "block";
            } else {
              alert(reason);
            }
            return;
          }

          input.value = "";
          await fetchChatMessages(false);
        } finally {
          input.disabled = false;
          if (sendBtn) sendBtn.disabled = false;
          input.focus();
        }
      });
    }
  });
})();