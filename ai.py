import os
import json
import re
import base64
import mimetypes
import unicodedata
import math
import time
import urllib.request
from difflib import SequenceMatcher
from typing import List, Optional

import numpy as np
import cv2
from dotenv import load_dotenv
from pydantic import BaseModel, Field
from google import genai
from google.genai import types

load_dotenv()

# 優先順に並べる（上が混雑503のとき自動的に次のモデルへ切り替える）
GEMINI_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
]

ALLOWED_CATEGORIES = [
    "財布",
    "スマートフォン",
    "鍵",
    "バッグ・かばん",
    "カード・身分証",
    "イヤホン・電子機器",
    "傘",
    "衣類・アクセサリー",
    "その他",
]


def _get_client() -> Optional[genai.Client]:
    """環境変数からAPIキーを取得してGeminiクライアントを返す"""
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        return None
    return genai.Client(api_key=api_key)


def _generate_with_retry(client: genai.Client, contents, config: types.GenerateContentConfig):
    """503混雑・429一時制限時にリトライおよび別モデルへの自動切り替えを行う"""
    last_error = None
    for model_name in GEMINI_MODELS:
        for attempt in range(2):
            try:
                return client.models.generate_content(
                    model=model_name,
                    contents=contents,
                    config=config,
                )
            except Exception as e:
                last_error = e
                err_str = str(e)
                # 503(混雑) や 429(一時制限) なら少し待ってリトライ、だめなら次のモデルへ
                if "503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str:
                    print(f"[GEMINI RETRY] model={model_name} attempt={attempt + 1} err={err_str[:120]}")
                    time.sleep(1.5 * (attempt + 1))
                    continue
                # 404(モデル未対応) の場合はすぐ次のモデルへ
                if "404" in err_str or "NOT_FOUND" in err_str:
                    break
                raise e
    raise last_error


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


class ImageAutoFillResult(BaseModel):
    name: str = Field(description="物の簡潔な名称（例：黒の革製二つ折り財布、白色ワイヤレスイヤホン）")
    category: str = Field(description="指定カテゴリ一覧から最も適切なもの1つ")
    color: str = Field(description="主な色（例：黒、白、ネイビー、ブラウン、シルバー）")
    description: str = Field(description="外見・素材・形状・目立つ特徴の簡潔な説明（100文字以内）")


class MessageModerationResult(BaseModel):
    is_inappropriate: bool = Field(
        description="脅迫・暴言・ハラスメント・詐欺・不当な金銭/謝礼要求・危険な場所への呼び出し・スパムに該当すればTrue"
    )
    reason: str = Field(
        description="不適切と判定した場合の簡潔な理由（問題なければ空文字）"
    )


class OwnershipVerifyResult(BaseModel):
    score: int = Field(description="申請内容が持ち主本人のものである可能性（0〜100の整数）")
    verdict: str = Field(description="HIGH（一致度高）/ MEDIUM（要確認）/ LOW（不一致の可能性）のいずれか")
    reason: str = Field(description="拾得者向けの簡潔な判定根拠（日本語1〜2文。非公開メモの具体的な文言はそのままオウム返ししない）")


def analyze_item_image(image_bytes: bytes, mime_type: str = "image/jpeg") -> dict:
    """アップロード画像から名称・カテゴリ・色・特徴をAI自動抽出"""
    client = _get_client()
    if not client:
        return {
            "name": "",
            "category": "その他",
            "color": "",
            "description": "※AI自動解析キーが未設定のため手動で入力してください。",
        }

    try:
        img_part = types.Part.from_bytes(data=image_bytes, mime_type=mime_type or "image/jpeg")
        prompt = f"""
あなたは遺失物管理システム「FIND IT」の登録アシスタントです。
添付された落とし物・拾得物の画像を解析し、フォーム入力用の情報をJSONで返してください。

【ルール】
- category は必ず次の選択肢のいずれか1つに完全一致させること：{", ".join(ALLOWED_CATEGORIES)}
- name は色や素材を含めた分かりやすい短い名称（25文字以内）にすること。
- color は代表的な日本語の色名（10文字以内）にすること。
- description は外見の特徴（素材、形状、ロゴの有無など）を簡潔にまとめること（個人情報は含めない）。
"""
        response = _generate_with_retry(
            client,
            contents=[img_part, prompt],
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=ImageAutoFillResult,
                temperature=0.2,
            ),
        )
        parsed = ImageAutoFillResult.model_validate_json(response.text)
        cat = parsed.category if parsed.category in ALLOWED_CATEGORIES else "その他"
        return {
            "name": parsed.name[:50],
            "category": cat,
            "color": parsed.color[:20],
            "description": parsed.description[:300],
        }
    except Exception as e:
        print(f"[IMAGE AUTOFILL ERROR] {type(e).__name__}: {e}")
        return {
            "name": "",
            "category": "その他",
            "color": "",
            "description": "",
        }


# 高速ブロック用NGパターン（暴言・脅迫・個人情報・外部SNS誘導・不当金銭要求）
NG_PATTERNS = [
    (r"(殺す|死ね|ぶっ飛ばす|殴る|脅迫|さらす|晒す|ストーカー)", "脅迫・攻撃的な表現が含まれています。"),
    (r"(振り込め|振込先|口座番号|PayPay|ペイペイ|Amazonギフト|アマギフ|電子マネー|謝礼を払え|金を出せ)", "金銭・電子マネーの要求や取引誘導は禁止されています。"),
    (r"(LINE\s*ID|ラインID|カカオ|Instagram|インスタ|Twitter|XのID|DMして|直電|電話番号)", "トラブル防止のため外部SNS・連絡先への誘導は禁止されています。"),
    (r"0[789]0[-\s]?\d{4}[-\s]?\d{4}", "プライバシー保護のため電話番号の記載は禁止されています。"),
]


def check_message_safety(message_text: str) -> tuple[bool, str]:
    """
    チャットメッセージの安全性を検証する。
    戻り値: (is_allowed: bool, block_reason: str)
    """
    text = (message_text or "").strip()
    if not text:
        return False, "メッセージが空です。"

    normalized = unicodedata.normalize("NFKC", text)

    # 1. 高速正規表現チェック
    for pattern, reason in NG_PATTERNS:
        if re.search(pattern, normalized, flags=re.IGNORECASE):
            return False, reason

    # 2. Gemini による文脈判定（利用可能な場合）
    client = _get_client()
    if client:
        try:
            prompt = f"""
あなたは遺失物マッチングアプリの安全監視AIです。
以下のチャットメッセージが「落とし物の返却・受け渡し調整の連絡」として不適切かどうかを判定してください。

【不適切（is_inappropriate=True）とする基準】
- 暴言、侮辱、脅迫、威圧的な言動
- ナンパ、出会い目的、ストーカー行為、プライベートな場所（自宅・密室など）への呼び出し
- 不当な金銭・謝礼・ギフト券の要求、詐欺的誘導
- 落とし物と無関係なスパム・宣伝

【許容（is_inappropriate=False）とする基準】
- 交番・警察署・駅窓口・大学事務局などの公共施設での受け渡し日程・場所の調整
- 遺失物受理番号や本人確認に関する丁寧なやりとり

対象メッセージ：
「{text}」
"""
            response = _generate_with_retry(
                client,
                contents=[prompt],
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=MessageModerationResult,
                    temperature=0.0,
                ),
            )
            res = MessageModerationResult.model_validate_json(response.text)
            if res.is_inappropriate:
                return False, res.reason or "不適切な内容が含まれているため送信できません。"
        except Exception as e:
            print(f"[MODERATION FALLBACK] {type(e).__name__}: {e}")

    return True, ""


def verify_ownership_proof(
    item_name: str,
    description: Optional[str],
    secret_note: Optional[str],
    proof_message: str,
) -> tuple[Optional[int], Optional[str], Optional[str]]:
    """
    拾得者の非公開メモ(secret_note)と申請者の本人確認メッセージ(proof_message)を照合する。
    戻り値: (score, verdict, reason)
    """
    if not secret_note or not secret_note.strip():
        return None, None, "拾得者の非公開メモが未登録のため、AI本人確認はスキップされました。"

    client = _get_client()
    if not client:
        return None, None, None

    try:
        prompt = f"""
あなたは遺失物管理アプリの本人確認補助AIです。
【拾得者の非公開メモ（持ち主しか知り得ない情報）】と【申請者の回答】を照合し、
申請者が本物の持ち主である可能性を評価してください。

【ルール】
- 表記ゆれや言い換え（例：「学生証」と「大学のIDカード」「黒の財布」と「ブラックのウォレット」）は柔軟に一致とみなす。
- 非公開メモの具体的な内容と矛盾する場合や、誰でも言えそうな曖昧な回答（「大切にしているものです」等）は score を低くする。
- verdict は score >= 75 なら "HIGH"、40〜74 なら "MEDIUM"、39以下なら "LOW" にする。
- reason は拾得者が承認/却下を判断するための簡潔なヒントにする（100文字以内）。

【対象アイテム】
- 名称: {item_name}
- 公開説明: {description or "なし"}

【拾得者の非公開メモ（極秘）】
{secret_note}

【申請者の本人確認メッセージ】
{proof_message}
"""
        response = _generate_with_retry(
            client,
            contents=[prompt],
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=OwnershipVerifyResult,
                temperature=0.1,
            ),
        )
        res = OwnershipVerifyResult.model_validate_json(response.text)
        score = max(0, min(100, int(res.score)))
        return score, res.verdict, res.reason
    except Exception as e:
        print(f"[OWNERSHIP VERIFY FALLBACK] {type(e).__name__}: {e}")
        return None, None, None


def extract_hsv_features(image_bytes: bytes) -> Optional[str]:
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


def _format_dt(dt_val) -> str:
    """datetime型・文字列型のどちらが渡されても安全にISO文字列へ変換する"""
    if hasattr(dt_val, "isoformat"):
        return dt_val.isoformat()
    return str(dt_val or "不明")


def _load_image_part(image_path: Optional[str]):
    """Data URI・HTTP(S) URL・ローカルファイルパスのすべてに対応してPartを生成する"""
    if not image_path:
        return None

    # 1. Data URI (Base64)
    if image_path.startswith("data:"):
        try:
            header, b64_data = image_path.split(",", 1)
            mime_type = header.split(";")[0].replace("data:", "") or "image/jpeg"
            data = base64.b64decode(b64_data)
            return types.Part.from_bytes(data=data, mime_type=mime_type)
        except Exception as e:
            print(f"[IMAGE DECODE ERROR] {e}")
            return None

    # 2. HTTP / HTTPS URL（Cloudinaryなどのクラウドストレージ保存時）
    if image_path.startswith("http://") or image_path.startswith("https://"):
        try:
            req = urllib.request.Request(
                image_path,
                headers={"User-Agent": "Mozilla/5.0"},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = resp.read()
                mime_type = resp.headers.get_content_type() or "image/jpeg"
            return types.Part.from_bytes(data=data, mime_type=mime_type)
        except Exception as e:
            print(f"[IMAGE URL FETCH ERROR] ({image_path}): {e}")
            return None

    # 3. ローカルファイルパス（先頭スラッシュの有無も吸収）
    local_path = image_path if os.path.exists(image_path) else image_path.lstrip("/")
    if os.path.exists(local_path):
        try:
            mime_type, _ = mimetypes.guess_type(local_path)
            if not mime_type:
                mime_type = "image/jpeg"
            with open(local_path, "rb") as f:
                data = f.read()
            return types.Part.from_bytes(data=data, mime_type=mime_type)
        except Exception as e:
            print(f"[IMAGE FILE READ ERROR] ({local_path}): {e}")
            return None

    return None


def _calculate_match_with_gemini(client: genai.Client, lost, found):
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
- 色: {getattr(lost, "color", None) or "未指定"}
- 特徴・説明: {getattr(lost, "description", None) or "なし"}
- 紛失日時: {_format_dt(getattr(lost, "event_datetime", None))}
- 紛失場所: {getattr(lost, "location", None) or "未指定"}
- 画像の有無: {"あり（添付画像を参照）" if lost_img_part else "なし"}

【拾得物（FOUND）】
- 名称: {found.name}
- カテゴリ: {found.category}
- 色: {getattr(found, "color", None) or "未指定"}
- 特徴・説明: {getattr(found, "description", None) or "なし"}
- 拾得日時: {_format_dt(getattr(found, "event_datetime", None))}
- 拾得場所: {getattr(found, "location", None) or "未指定"}
- 画像の有無: {"あり（添付画像を参照）" if found_img_part else "なし"}
"""

    contents = []
    if lost_img_part:
        contents.append(lost_img_part)
    if found_img_part:
        contents.append(found_img_part)
    contents.append(prompt)

    response = _generate_with_retry(
        client,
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


def calc_distance_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    R = 6371000
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * R * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _calculate_match_fallback(lost, found, lost_feat=None, found_feat=None):
    im_score = 0.0
    has_img = bool(
        lost_feat and found_feat and
        getattr(lost_feat, "embedding_json", None) and getattr(found_feat, "embedding_json", None)
    )

    if has_img:
        v1 = np.array(json.loads(lost_feat.embedding_json))
        v2 = np.array(json.loads(found_feat.embedding_json))
        sim = float(np.dot(v1, v2) / (np.linalg.norm(v1) * np.linalg.norm(v2) + 1e-7))
        im_score = max(0.0, min(1.0, sim))

    cat_score = 1.0 if lost.category == found.category else 0.0

    lost_color = _normalize_text(getattr(lost, "color", ""))
    found_color = _normalize_text(getattr(found, "color", ""))
    color_score = 1.0 if (lost_color and found_color and (lost_color in found_color or found_color in lost_color)) else 0.0

    date_score = 0.0
    try:
        diff_hours = (found.event_datetime - lost.event_datetime).total_seconds() / 3600.0
        if -6.0 <= diff_hours < 0:
            date_score = 0.85 if diff_hours >= -2.0 else 0.6
        elif 0 <= diff_hours <= 24:
            date_score = 1.0
        elif 24 < diff_hours <= 72:
            date_score = 0.7
        elif 72 < diff_hours <= 168:
            date_score = 0.3
    except Exception:
        date_score = 0.0

    loc_score = 0.0
    dist_m = None
    has_coords = (
        getattr(lost, "latitude", None) is not None and getattr(lost, "longitude", None) is not None and
        getattr(found, "latitude", None) is not None and getattr(found, "longitude", None) is not None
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
        lost_loc = _normalize_text(getattr(lost, "location", ""))
        found_loc = _normalize_text(getattr(found, "location", ""))
        if lost_loc and found_loc and (lost_loc in found_loc or found_loc in lost_loc):
            loc_score = 1.0

    lost_full = _normalize_text(f"{lost.name} {getattr(lost, 'description', '') or ''}")
    found_full = _normalize_text(f"{found.name} {getattr(found, 'description', '') or ''}")
    text_score = SequenceMatcher(None, lost_full, found_full).ratio() if (lost_full and found_full) else 0.0

    weights = [0.40, 0.15, 0.15, 0.10, 0.10, 0.10] if has_img else [0.00, 0.30, 0.25, 0.15, 0.15, 0.15]
    scores = [im_score, cat_score, text_score, color_score, date_score, loc_score]
    total = sum(w * s for w, s in zip(weights, scores))

    reasons = []
    if cat_score > 0:
        reasons.append(f"カテゴリ一致（{lost.category}）")
    if color_score > 0:
        reasons.append(f"色の類似（{lost.color}）")
    if dist_m is not None and dist_m <= 500:
        reasons.append(f"場所が近接（約{int(dist_m)}m以内）")
    elif loc_score > 0:
        reasons.append("場所エリアが一致")
    if date_score >= 0.7:
        reasons.append("発生日時が近接")
    if im_score >= 0.6:
        reasons.append(f"画像の色味・特徴が類似（{int(im_score * 100)}%）")
    if not reasons:
        reasons.append("名称・特徴のテキスト類似度による候補")

    return round(total, 4), round(im_score, 4), json.dumps(reasons, ensure_ascii=False)


def calculate_match(lost, found, lost_feat=None, found_feat=None):
    """Gemini API 優先で照合し、エラー・レート制限時はローカル判定へ自動フォールバック"""
    client = _get_client()
    if not client:
        print("[GEMINI MATCH SKIPPED] GEMINI_API_KEY is not set.")
        return _calculate_match_fallback(lost, found, lost_feat, found_feat)

    try:
        return _calculate_match_with_gemini(client, lost, found)
    except Exception as e:
        print(f"[GEMINI MATCH FALLBACK] {type(e).__name__}: {e}")
        return _calculate_match_fallback(lost, found, lost_feat, found_feat)