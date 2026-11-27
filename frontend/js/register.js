const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `http://${API_HOST}:8000`;

// トラブルになりやすい貴重品カテゴリ
const VALUABLE_CATEGORIES = ["財布", "スマートフォン", "鍵", "カード・身分証"];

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

async function resolveUserId(auth) {
  if (!auth) return null;

  if (auth.user) {
    const id = auth.user.userId || auth.user.user_id || auth.user.id;
    if (id) return String(id);
  }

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

function updatePoliceNoticeVisibility() {
  const selectedType = document.querySelector('input[name="item_type"]:checked')?.value;
  const category = document.getElementById("category").value;
  const noticeBox = document.getElementById("policeNoticeBox");
  const policeInput = document.getElementById("police_station");

  if (!noticeBox || !policeInput) return;

  const isFoundValuable =
    selectedType === "FOUND" && VALUABLE_CATEGORIES.includes(category);

  if (isFoundValuable) {
    noticeBox.style.display = "block";
    policeInput.required = true;
  } else {
    noticeBox.style.display = "none";
    policeInput.required = false;
    policeInput.value = "";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("itemForm");
  const submitBtn = document.getElementById("submitBtn");
  const messageDiv = document.getElementById("form-message");
  const categorySelect = document.getElementById("category");
  const typeRadios = document.querySelectorAll('input[name="item_type"]');

  typeRadios.forEach((radio) => {
    radio.addEventListener("change", updatePoliceNoticeVisibility);
  });
  categorySelect.addEventListener("change", updatePoliceNoticeVisibility);
  updatePoliceNoticeVisibility();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const imageInput = document.getElementById("image");
    if (imageInput.files.length > 0) {
      const file = imageInput.files[0];
      const maxSize = 5 * 1024 * 1024;
      if (file.size > maxSize) {
        messageDiv.style.color = "#dc2626";
        messageDiv.textContent = "画像サイズは5MB以下にしてください。";
        return;
      }
    }

    const auth = getAuthData();
    const userId = await resolveUserId(auth);

    if (!auth || !userId) {
      messageDiv.style.color = "#dc2626";
      messageDiv.textContent = "登録するにはログインが必要です。先にログインしてください。";
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "登録中...";
    messageDiv.style.color = "#0284c7";
    messageDiv.textContent = "データを送信しています...";

    try {
      const formData = new FormData(form);
      formData.append("user_id", userId);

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

      await response.json();

      messageDiv.style.color = "#0d9488";
      messageDiv.textContent = "登録が完了しました！登録一覧画面へ移動します...";

      window.location.href = "my-items.html";
    } catch (error) {
      console.error("アイテム登録エラー:", error);
      messageDiv.style.color = "#dc2626";
      messageDiv.textContent = error.message || "登録中にエラーが発生しました。";
      submitBtn.disabled = false;
      submitBtn.textContent = "この内容で登録する";
    }
  });
});