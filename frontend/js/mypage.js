document.addEventListener("DOMContentLoaded", () => {
  const API_BASE = "http://127.0.0.1:8000/api/v1/auth";

  // 1. ログイン状態の確認
  const rawAuth = localStorage.getItem("findit_auth_user");
  if (!rawAuth) {
    window.location.href = "login.html";
    return;
  }

  let authData;
  try {
    authData = JSON.parse(rawAuth);
  } catch (e) {
    localStorage.removeItem("findit_auth_user");
    window.location.href = "login.html";
    return;
  }

  const user = authData.user || {};
  const userId = user.id ?? authData.userId;
  const userName = user.name || authData.name || "ユーザー";
  const userEmail = user.email || authData.email || "";

  // 2. プロフィール情報の画面反映（mypage.html のIDに完全対応）
  const nameEl = document.getElementById("displayUserName");
  const emailEl = document.getElementById("displayUserEmail");
  const idEl = document.getElementById("displayUserId");
  const avatarEl = document.getElementById("profileAvatar");

  if (nameEl) nameEl.textContent = userName;
  if (emailEl) emailEl.textContent = userEmail;
  if (idEl && userId !== undefined) idEl.textContent = `ユーザーID: #${userId}`;
  if (avatarEl && userName) avatarEl.textContent = userName.charAt(0).toUpperCase();

  // 3. ログアウト処理（ホーム画面へ遷移）
  const logoutBtn = document.getElementById("logoutBtn");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", (e) => {
      e.preventDefault();
      localStorage.removeItem("findit_auth_user");
      localStorage.removeItem("accessToken");
      localStorage.removeItem("user");
      window.location.href = "index.html";
    });
  }

  // 4. 退会処理（DELETE /api/v1/auth/withdraw/{user_id}）
  const withdrawBtn = document.getElementById("withdrawBtn");
  if (withdrawBtn) {
    withdrawBtn.addEventListener("click", async (e) => {
      e.preventDefault();

      if (userId === undefined || userId === null) {
        alert("ユーザーIDが取得できませんでした。一度ログアウトして再度ログインしてください。");
        return;
      }

      if (!confirm("本当に退会しますか？アカウントと登録データはすべて削除され、元に戻せません。")) {
        return;
      }

      withdrawBtn.disabled = true;
      withdrawBtn.textContent = "退会処理中...";

      try {
        const token = authData.accessToken;
        const res = await fetch(`${API_BASE}/withdraw/${encodeURIComponent(userId)}`, {
          method: "DELETE",
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        });

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.detail || "退会処理に失敗しました");
        }

        // 認証情報をすべて削除してホーム画面へ遷移
        localStorage.removeItem("findit_auth_user");
        localStorage.removeItem("accessToken");
        localStorage.removeItem("user");

        alert(data.message || "退会処理が完了しました。");
        window.location.href = "index.html";
      } catch (err) {
        alert(err.message);
        withdrawBtn.disabled = false;
        withdrawBtn.textContent = "退会する（アカウント削除）";
      }
    });
  }
});