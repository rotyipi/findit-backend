const API_HOST = window.location.hostname || "127.0.0.1";
const API_BASE_URL = `https://findit-api-kuar.onrender.com`;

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
// register.js

document.addEventListener('DOMContentLoaded', () => {
  initMap();
});

function initMap() {
  const mapEl = document.getElementById('map');
  if (!mapEl) return;

  // ① 地図の初期設定（岡山駅周辺を中心に、ズーム倍率15で表示）
  const defaultLat = 34.6665;
  const defaultLng = 133.9185;
  const map = L.map('map').setView([defaultLat, defaultLng], 15);

  // OpenStreetMapの地図画像を読み込む
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);

  let marker = null; // ピンを保持する変数
  let circle = null; // 半径200mの円を保持する変数

  // ② ピンと半径200mの円を立てる・移動する処理
  async function setPin(lat, lng) {
    if (marker) {
      // すでにピンがある場合は位置を移動する
      marker.setLatLng([lat, lng]);
      circle.setLatLng([lat, lng]);
    } else {
      // 初めての場合はピンと円を新しく作る
      marker = L.marker([lat, lng], { draggable: true }).addTo(map);
      circle = L.circle([lat, lng], {
        radius: 200,         // 半径200m
        color: '#0284c7',    // 枠線の色
        fillColor: '#0ea5e9',// 塗りつぶしの色
        fillOpacity: 0.15    // 透明度
      }).addTo(map);

      // ピンをドラッグして動かしたときも、円と住所を更新する
      marker.on('dragend', (e) => {
        const pos = e.target.getLatLng();
        circle.setLatLng(pos);
        updateLocationFields(pos.lat, pos.lng);
      });
    }

    // 緯度・経度と住所欄を更新
    await updateLocationFields(lat, lng);
  }

  // ③ 緯度・経度を隠しフィールドに入れ、住所を自動取得する処理
  async function updateLocationFields(lat, lng) {
    // サーバー送信用（hidden）に小数点6桁でセット
    document.getElementById('latitude').value = lat.toFixed(6);
    document.getElementById('longitude').value = lng.toFixed(6);

    const locationInput = document.getElementById('location');
    locationInput.placeholder = '住所を取得中...';

    try {
      // 緯度・経度から住所を調べる（OpenStreetMapの無料API）
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&accept-language=ja`
      );
      if (!res.ok) throw new Error('住所取得失敗');

      const data = await res.json();
      if (data && data.address) {
        const addr = data.address;
        // 日本の住所として見やすい順に並べる
        const parts = [
          addr.province || addr.state || '',
          addr.city || addr.town || addr.village || '',
          addr.suburb || addr.city_district || '',
          addr.neighbourhood || addr.quarter || addr.road || '',
          addr.amenity || addr.building || ''
        ].filter(Boolean);

        // 最大100文字に収めて入力欄にセット
        const formattedAddress = (parts.join(' ') || data.display_name).slice(0, 100);
        locationInput.value = formattedAddress;
      }
    } catch (err) {
      console.error('住所取得エラー:', err);
      // 取得できなかった場合は緯度・経度を仮で入れる
      locationInput.value = `緯度:${lat.toFixed(4)}, 経度:${lng.toFixed(4)}`;
    }
  }

  // ④ 地図をクリックしたときにピンを立てる
  map.on('click', (e) => {
    setPin(e.latlng.lat, e.latlng.lng);
  });

  // ⑤ 「現在地周辺を表示」ボタンを押したときの処理
  const currentBtn = document.getElementById('current-location-btn');
  if (currentBtn) {
    currentBtn.addEventListener('click', () => {
      if (!navigator.geolocation) {
        alert('お使いのブラウザは位置情報取得に対応していません。');
        return;
      }

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude } = pos.coords;
          map.setView([latitude, longitude], 16);
          setPin(latitude, longitude);
        },
        () => {
          alert('現在地を取得できませんでした。ブラウザの位置情報許可を確認してください。');
        }
      );
    });
  }
}
