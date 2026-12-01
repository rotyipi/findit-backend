const API_BASE = "https://findit-api-kuar.onrender.com/api/v1";
// ログイン情報を取得
function getAuthData() {
  try {
    return JSON.parse(
      localStorage.getItem("findit_auth_user") || "null"
    );
  } catch {
    return null;
  }
}

// ログイン中のトークンを取得
function getAccessToken() {
  return getAuthData()?.accessToken || null;
}

// 認証付きAPIリクエスト
async function authFetch(url, options = {}) {
  const token = getAccessToken();

  if (!token) {
    alert("ログインが必要です");
    window.location.href = "login.html";
    throw new Error("認証情報がありません");
  }

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(url, {
    ...options,
    headers
  });

  // トークンの期限切れなど
  if (response.status === 401) {
    localStorage.removeItem("findit_auth_user");
    alert("ログインの有効期限が切れました。再度ログインしてください。");
    window.location.href = "login.html";
    throw new Error("認証の有効期限が切れています");
  }

  return response;
}