const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `https://findit-api-kuar.onrender.com`;

const API_ENDPOINTS = {
  register: `${API_BASE_URL}/api/v1/auth/register`,
  verifyOtp: `${API_BASE_URL}/api/v1/auth/verify-otp`,
  login: `${API_BASE_URL}/api/v1/auth/login`,
};

const STORAGE_KEY = "findit_auth_user";
const PROFILE_NAME_CACHE_KEY = "findit_profile_names";

function saveAuthUser(userData) {
  const resolvedName =
    userData.name ||
    userData.username ||
    userData.user?.name ||
    userData.user?.username ||
    (userData.email ? getProfileNameCache()[userData.email] : null) ||
    "ゲストユーザー";

  if (userData.email && resolvedName !== "ゲストユーザー") {
    const cache = getProfileNameCache();
    cache[userData.email] = resolvedName;
    localStorage.setItem(PROFILE_NAME_CACHE_KEY, JSON.stringify(cache));
  }

  const normalizedUser = {
    ...userData,
    name: resolvedName,
    username: resolvedName,
    display_name: resolvedName,
  };

  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizedUser));
}

function getProfileNameCache() {
  try {
    return JSON.parse(localStorage.getItem(PROFILE_NAME_CACHE_KEY)) || {};
  } catch {
    return {};
  }
}

function getAuthUser() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function getDisplayName() {
  const user = getAuthUser();
  if (!user) return "ゲスト";
  return user.display_name || user.name || user.username || "ユーザー";
}

function logoutUser() {
  localStorage.removeItem(STORAGE_KEY);
  window.location.href = "index.html";
}

function requireAuth() {
  const user = getAuthUser();
  if (!user) {
    window.location.href = "login.html";
    return null;
  }
  return user;
}

// ★ schemas.py の UserRegister(email, password, name) に合わせて送信
async function apiRegister(name, email, password) {
  const response = await fetch(API_ENDPOINTS.register, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map((d) => `${d.loc?.slice(-1)[0] || ""}: ${d.msg}`).join(", ")
      : data.detail || "新規登録に失敗しました";
    throw new Error(detail);
  }
  return data;
}

// ★ schemas.py の OtpVerifyRequest(userId, otpCode) に合わせて送信
async function apiVerifyOtp(userId, otpCode) {
  const response = await fetch(API_ENDPOINTS.verifyOtp, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, otpCode }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map((d) => d.msg).join(", ")
      : data.detail || "認証コードの確認に失敗しました";
    throw new Error(detail);
  }
  return data;
}

// ★ schemas.py の LoginRequest(email, password) に合わせて送信
async function apiLogin(email, password) {
  const response = await fetch(API_ENDPOINTS.login, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = Array.isArray(data.detail)
      ? data.detail.map((d) => d.msg).join(", ")
      : data.detail || "メールアドレスまたはパスワードが正しくありません";
    throw new Error(detail);
  }
  return data;
}