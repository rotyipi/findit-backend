import os
import json
import re
import mimetypes
import unicodedata
from difflib import SequenceMatcher
from typing import List

import numpy as np
import cv2
from dotenv import load_dotenv
from pydantic import BaseModel, Field
from google import genai
from google.genai import types

# .env から環境変数を読み込む
load_dotenv()

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
client = genai.Client(api_key=GEMINI_API_KEY) if GEMINI_API_KEY else None

# 無料枠が広い高速マルチモーダルモデルを使用
GEMINI_MODEL = "gemini-3.5-flash-lite"


class MatchEvaluation(BaseModel):
    total_score: float = Field(
        description="落し物と拾得物が同一物である総合一致度（0.0〜1.0の小数）"
    )
    image_similarity: float = Field(
        description="画像同士の視覚的類似度（0.0〜1.0の小数。どちらかに画像がない場合は0.0）"
    )
    reasons: List[str] = Field(
        description="一致または類似していると判断した具体的な理由の日本語リスト（最大4項目）"
    )
import json
import math


def extract_hsv_features(image_bytes: bytes) -> str:
    """フォールバックおよび画像特徴保存用のHSVヒストグラム抽出"""
    np_arr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    if img is None:
        return None
    img = cv2.resize(img, (64, 64))
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1, 2], None, [8, 8, 8], [0, 180, 0, 256, 0, 256])
    hist = cv2.normalize(hist, hist).flatten()
    return json.dumps(hist.tolist())


def _load_image_part(image_path: str | None):
    """保存済み画像ファイルを Gemini API 入力用の Part に変換"""
    if not image_path or not os.path.exists(image_path):
        return None
    mime_type, _ = mimetypes.guess_type(image_path)
    if not mime_type:
        mime_type = "image/jpeg"
    with open(image_path, "rb") as f:
        data = f.read()
    return types.Part.from_bytes(data=data, mime_type=mime_type)


def _calculate_match_with_gemini(lost, found):
    """gemini-3.5-flash-lite によるマルチモーダル同一物判定"""
    lost_img_part = _load_image_part(getattr(lost, "image_path", None))
    found_img_part = _load_image_part(getattr(found, "image_path", None))

    prompt = f"""
あなたは遺失物管理システム「FIND IT」のAI照合アシスタントです。
以下の【落し物（LOST）】と【拾得物（FOUND）】が同じ持ち物である可能性を総合的に判定してください。

【判定ルール】
1. カテゴリ・名称・色・特徴説明の意味的な一致度を評価する（表記ゆれや言い換えも考慮する）。
2. 発生日時の整合性を確認する（原則として拾得日時は紛失日時以降だが、記憶違いによる6時間程度までの前後誤差は許容する）。
3. 場所エリアの近接性・関連性を評価する。
4. 画像が添付されている場合は、形状・素材・色味・傷・ロゴなどの視覚的特徴を比較する（撮影角度や照明の違いを考慮する）。
5. 別の物と判断できる場合（色が明らかに違う、特徴が矛盾する等）は total_score を 0.2 未満にする。
6. reasons には、一致・類似している具体的な根拠をユーザーに分かりやすい日本語で簡潔に記述する。

【落し物（LOST）】
- 名称: {lost.name}
- カテゴリ: {lost.category}
- 色: {lost.color or "未指定"}
- 特徴・説明: {lost.description or "なし"}
- 紛失日時: {lost.event_datetime.isoformat()}
- 紛失場所: {lost.location}
- 画像の有無: {"あり（添付1枚目）" if lost_img_part else "なし"}

【拾得物（FOUND）】
- 名称: {found.name}
- カテゴリ: {found.category}
- 色: {found.color or "未指定"}
- 特徴・説明: {found.description or "なし"}
- 拾得日時: {found.event_datetime.isoformat()}
- 拾得場所: {found.location}
- 画像の有無: {"あり（添付画像を参照）" if found_img_part else "なし"}
"""

    contents = []
    if lost_img_part:
        contents.append(lost_img_part)
    if found_img_part:
        contents.append(found_img_part)
    contents.append(prompt)

    response = client.models.generate_content(
        model=GEMINI_MODEL,
        contents=contents,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=MatchEvaluation,
            temperature=0.1,
        ),
    )

    result = MatchEvaluation.model_validate_json(response.text)
    total = max(0.0, min(1.0, float(result.total_score)))
    im_score = max(0.0, min(1.0, float(result.image_similarity)))
    return total, im_score, json.dumps(result.reasons, ensure_ascii=False)


def _normalize_text(text: str) -> str:
    if not text:
        return ""
    normalized = unicodedata.normalize("NFKC", text).lower()
    return re.sub(r"[\s\W_]+", "", normalized)


def _calculate_match_fallback(lost, found, lost_feat=None, found_feat=None):
    """Gemini API 未設定またはエラー時のフォールバック判定"""
    im_score = 0.0
    has_img = bool(
        lost_feat and found_feat and
        lost_feat.embedding_json and found_feat.embedding_json
    )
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

    lost_color = _normalize_text(getattr(lost, "color", ""))
    found_color = _normalize_text(getattr(found, "color", ""))
    color_score = 1.0 if (lost_color and found_color and (lost_color in found_color or found_color in lost_color)) else 0.0

    diff_hours = (found.event_datetime - lost.event_datetime).total_seconds() / 3600.0
    date_score = 0.0
    if -6.0 <= diff_hours < 0:
        date_score = 0.85 if diff_hours >= -2.0 else 0.6
    elif 0 <= diff_hours <= 24:
        date_score = 1.0
    elif 24 < diff_hours <= 72:
        date_score = 0.7
    elif 72 < diff_hours <= 168:
        date_score = 0.3

    lost_loc = _normalize_text(getattr(lost, "location", ""))
    found_loc = _normalize_text(getattr(found, "location", ""))
    loc_score = 1.0 if (lost_loc and found_loc and (lost_loc in found_loc or found_loc in lost_loc)) else 0.0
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

    lost_full = _normalize_text(f"{lost.name} {lost.description or ''}")
    found_full = _normalize_text(f"{found.name} {found.description or ''}")
    text_score = SequenceMatcher(None, lost_full, found_full).ratio() if (lost_full and found_full) else 0.0

    weights = [0.40, 0.15, 0.15, 0.10, 0.10, 0.10] if has_img else [0.00, 0.30, 0.25, 0.15, 0.15, 0.15]
    scores = [im_score, cat_score, text_score, color_score, date_score, loc_score]
    total = sum(w * s for w, s in zip(weights, scores))

    reasons = []
    if cat_score == 1.0:
        reasons.append("カテゴリが一致しています")
    if im_score >= 0.7:
        reasons.append("画像の形状・色が類似しています")
    if text_score >= 0.45:
        reasons.append("名称や特徴の記述が類似しています")
    if color_score >= 0.8:
        reasons.append("色が一致しています")
    if date_score >= 0.6:
        reasons.append("発生日時が近接しています")
    if loc_score >= 0.5:
        reasons.append("場所エリアが一致しています")

    return total, im_score, json.dumps(reasons, ensure_ascii=False)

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

def calculate_match(lost, found, lost_feat=None, found_feat=None):
    """Gemini API が有効なら gemini-3.5-flash-lite で判定し、失敗時はフォールバックで計算"""
    if client is not None:
        try:
            return _calculate_match_with_gemini(lost, found)
        except Exception as e:
            print(f"[GEMINI MATCH FALLBACK] {e}")

    return _calculate_match_fallback(lost, found, lost_feat, found_feat)