import numpy as np
import cv2
import json
import math


def extract_hsv_features(image_bytes: bytes) -> str:
    np_arr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    if img is None:
        return None
    img = cv2.resize(img, (64, 64))
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1, 2], None, [8, 8, 8], [0, 180, 0, 256, 0, 256])
    hist = cv2.normalize(hist, hist).flatten()
    return json.dumps(hist.tolist())


def calc_distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """2点の緯度・経度から直線距離（メートル）を計算する（ハバーサイン公式）"""
    R = 6371000  # 地球の半径（m）
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)

    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def calculate_match(lost, found, lost_feat=None, found_feat=None):
    im_score = 0.0
    has_img = lost_feat and found_feat and lost_feat.embedding_json and found_feat.embedding_json

    if has_img:
        v1 = np.array(json.loads(lost_feat.embedding_json))
        v2 = np.array(json.loads(found_feat.embedding_json))
        sim = float(np.dot(v1, v2) / (np.linalg.norm(v1) * np.linalg.norm(v2) + 1e-7))
        im_score = max(0.0, min(1.0, sim))

    cat_score = 1.0 if lost.category == found.category else 0.0
    color_score = 1.0 if (lost.color and found.color and lost.color == found.color) else (0.5 if lost.color and found.color else 0.0)

    diff_hours = (found.event_datetime - lost.event_datetime).total_seconds() / 3600.0
    date_score = 0.0
    if diff_hours >= 0:
        if diff_hours <= 24:
            date_score = 1.0
        elif diff_hours <= 72:
            date_score = 0.7
        elif diff_hours <= 168:
            date_score = 0.3

    # 場所スコア（両方に緯度・経度がある場合は距離で判定、なければ文字列一致）
    loc_score = 0.0
    dist_m = None
    has_coords = (
        lost.latitude is not None and lost.longitude is not None and
        found.latitude is not None and found.longitude is not None
    )

    if has_coords:
        dist_m = calc_distance_m(
            float(lost.latitude), float(lost.longitude),
            float(found.latitude), float(found.longitude)
        )
        if dist_m <= 200:
            loc_score = 1.0
        elif dist_m <= 500:
            loc_score = 0.5
    else:
        if lost.location in found.location or found.location in lost.location:
            loc_score = 1.0

    weights = [0.5, 0.2, 0.15, 0.1, 0.05] if has_img else [0.0, 0.4, 0.3, 0.15, 0.15]
    scores = [im_score, cat_score, color_score, date_score, loc_score]
    total = sum(w * s for w, s in zip(weights, scores))

    reasons = []
    if cat_score == 1.0:
        reasons.append("カテゴリが一致しています")
    if im_score >= 0.7:
        reasons.append("画像の形状・色が類似しています")
    if color_score >= 0.5:
        reasons.append("色が一致または類似しています")
    if date_score >= 0.7:
        reasons.append("発生日時が近接しています")
    if dist_m is not None:
        if dist_m <= 200:
            reasons.append(f"場所が半径200m以内です（約{int(dist_m)}m）")
        elif dist_m <= 500:
            reasons.append(f"場所が近接しています（約{int(dist_m)}m）")
    elif loc_score >= 0.5:
        reasons.append("場所エリアが一致しています")

    return total, im_score, json.dumps(reasons, ensure_ascii=False)