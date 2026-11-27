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