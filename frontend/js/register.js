const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `http://${API_HOST}:8000`;

// login.js と同じキー（findit_auth_user）から認証情報を取得
function getAuthData() {
  const raw = localStorage.getItem("findit_auth_user");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error("認証情報のパースに失敗しました:", e);
    return null;
  }
}

// ユーザーIDを取得（userオブジェクト または /api/v1/auth/me から解決）
async function resolveUserId(auth) {
  if (!auth) return null;

  if (auth.user) {
    const id = auth.user.userId || auth.user.user_id || auth.user.id;
    if (id) return String(id);
  }

  // userオブジェクト内にIDが見当たらない場合は /api/v1/auth/me から取得
  if (auth.accessToken) {
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/auth/me`, {
        headers: {
          "Authorization": `Bearer ${auth.accessToken}`
        }
      });
      if (res.ok) {
        const me = await res.json();
        const id = me.userId || me.user_id || me.id;
        if (id) return String(id);
      }
    } catch (e) {
      console.warn("ユーザー情報の取得に失敗しました:", e);
    }
  }

  return null;
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("itemForm");
  const submitBtn = document.getElementById("submitBtn");
  const messageDiv = document.getElementById("form-message");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    // 画像サイズチェック（5MB上限）
    const imageInput = document.getElementById("image");
    if (imageInput.files.length > 0) {
      const file = imageInput.files[0];
      const maxSize = 5 * 1024 * 1024; // 5MB
      if (file.size > maxSize) {
        messageDiv.style.color = "#d9534f";
        messageDiv.textContent = "画像サイズは5MB以下にしてください。";
        return;
      }
    }

    // ログイン状態と user_id の確認
    const auth = getAuthData();
    const userId = await resolveUserId(auth);

    if (!auth || !userId) {
      messageDiv.style.color = "#d9534f";
      messageDiv.textContent = "登録するにはログインが必要です。先にログインしてください。";
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "登録中...";
    messageDiv.style.color = "#666";
    messageDiv.textContent = "データを送信しています...";

    try {
      const formData = new FormData(form);
      formData.append("user_id", userId);

      // 画像が選択されていない場合は空ファイルを送らないように削除
      if (imageInput.files.length === 0) {
        formData.delete("image");
      }

      const headers = auth.accessToken
        ? { "Authorization": `Bearer ${auth.accessToken}` }
        : {};

      const response = await fetch(`${API_BASE_URL}/api/v1/items`, {
        method: "POST",
        headers,
        body: formData
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        console.error("サーバーエラー詳細:", errorData);

        let errorMessage = `登録に失敗しました (${response.status})`;
        if (Array.isArray(errorData.detail)) {
          errorMessage = errorData.detail
            .map(err => {
              const field = err.loc ? err.loc.join(" > ") : "不明な項目";
              return `【${field}】${err.msg}`;
            })
            .join(" / ");
        } else if (typeof errorData.detail === "string") {
          errorMessage = errorData.detail;
        }

        throw new Error(errorMessage);
      }

      const data = await response.json();
      const publicId =
        data.publicId ||
        data.public_id ||
        (data.item && (data.item.publicId || data.item.public_id));

      messageDiv.style.color = "#4caf50";
      messageDiv.textContent = "登録が完了しました。AIマッチング画面へ移動します...";

      if (publicId) {
        window.location.href = `match-results.html?publicId=${encodeURIComponent(publicId)}`;
      } else {
        window.location.href = "match-results.html";
      }
    } catch (error) {
      console.error("アイテム登録エラー:", error);
      messageDiv.style.color = "#d9534f";
      messageDiv.textContent = error.message || "登録中にエラーが発生しました。";
      submitBtn.disabled = false;
      submitBtn.textContent = "登録する";
    }
  });
});