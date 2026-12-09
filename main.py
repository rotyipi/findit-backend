import os
import random
import uuid
import json
import base64
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Optional

import cv2
import numpy as np
from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from sqlalchemy import text, inspect
from sqlalchemy.orm import Session

import models
import schemas
import auth
import ai
from database import engine, get_db, SessionLocal
from email_utils import send_otp_email

# 公開URL（クラウドデプロイ時は環境変数 BASE_URL に Render の URL を設定）
BASE_URL = os.getenv("BASE_URL", "http://127.0.0.1:8000").rstrip("/")

# 受け取り完了（RESOLVED）から自動削除するまでの時間（分）
AUTO_DELETE_AFTER_MINUTES = 60 * 24

# DBテーブルの自動作成
models.Base.metadata.create_all(bind=engine)

# 既存の MySQL テーブルに不足カラムが無ければ自動追加 ＆ 画像カラム拡張
with engine.begin() as conn:
    inspector = inspect(conn)
    if "items" in inspector.get_table_names():
        columns = [col["name"] for col in inspector.get_columns("items")]
        if "police_station" not in columns:
            conn.execute(text("ALTER TABLE items ADD COLUMN police_station VARCHAR(100) NULL AFTER location"))
        if "resolved_at" not in columns:
            conn.execute(text("ALTER TABLE items ADD COLUMN resolved_at DATETIME NULL AFTER status"))
        if "latitude" not in columns:
            conn.execute(text("ALTER TABLE items ADD COLUMN latitude DOUBLE NULL AFTER location"))
        if "longitude" not in columns:
            conn.execute(text("ALTER TABLE items ADD COLUMN longitude DOUBLE NULL AFTER latitude"))
        try:
            conn.execute(text("ALTER TABLE items MODIFY COLUMN image_path LONGTEXT NULL"))
        except Exception as e:
            print(f"[DB MIGRATION NOTICE] image_path modify: {e}")


def format_image_url(image_path: Optional[str]) -> Optional[str]:
    """DB内の画像データ（Data URL またはファイルパス）をフロントエンド表示用URLに変換"""
    if not image_path:
        return None
    if image_path.startswith("data:") or image_path.startswith("http"):
        return image_path
    return f"{BASE_URL}/{image_path}"


def encode_image_to_data_url(image_bytes: bytes) -> str:
    """画像を長辺800pxのJPEGに圧縮し、DB永続保存用のData URL文字列に変換"""
    np_arr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(np_arr, cv2.IMREAD_COLOR)
    if img is not None:
        h, w = img.shape[:2]
        max_side = 800
        if max(h, w) > max_side:
            scale = max_side / max(h, w)
            img = cv2.resize(img, (int(w * scale), int(h * scale)))
        _, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
        b64 = base64.b64encode(buf.tobytes()).decode("utf-8")
        return f"data:image/jpeg;base64,{b64}"
    b64 = base64.b64encode(image_bytes).decode("utf-8")
    return f"data:image/jpeg;base64,{b64}"


def serialize_item(item: models.Item) -> dict:
    """Itemモデルをフロントエンド共通の辞書形式に変換"""
    return {
        "item_id": item.item_id,
        "public_id": item.public_id,
        "publicId": item.public_id,
        "user_id": item.user_id,
        "item_type": item.item_type,
        "name": item.name,
        "category": item.category,
        "color": item.color,
        "description": item.description,
        "event_datetime": item.event_datetime.isoformat(),
        "location": item.location,
        "latitude": float(item.latitude) if getattr(item, "latitude", None) is not None else None,
        "longitude": float(item.longitude) if getattr(item, "longitude", None) is not None else None,
        "police_station": item.police_station,
        "status": item.status,
        "resolved_at": item.resolved_at.isoformat() if item.resolved_at else None,
        "image_url": format_image_url(item.image_path),
    }


def run_matching_for_item(db: Session, target_item: models.Item, target_feat: Optional[models.ItemFeature] = None):
    """対象アイテムと反対種別の ACTIVE アイテムすべてをAI照合してDBに保存"""
    if target_feat is None:
        target_feat = (
            db.query(models.ItemFeature)
            .filter(models.ItemFeature.item_id == target_item.item_id)
            .first()
        )

    opp_type = "FOUND" if target_item.item_type == "LOST" else "LOST"
    opp_items = (
        db.query(models.Item)
        .filter(
            models.Item.item_type == opp_type,
            models.Item.status == "ACTIVE",
            models.Item.user_id != target_item.user_id,
        )
        .all()
    )

    for opp in opp_items:
        if (
            opp.category != target_item.category
            and target_item.category != "その他"
            and opp.category != "その他"
        ):
            continue

        opp_feat = (
            db.query(models.ItemFeature)
            .filter(models.ItemFeature.item_id == opp.item_id)
            .first()
        )
        lost = target_item if target_item.item_type == "LOST" else opp
        found = opp if target_item.item_type == "LOST" else target_item
        lost_f = target_feat if target_item.item_type == "LOST" else opp_feat
        found_f = opp_feat if target_item.item_type == "LOST" else target_feat

        existing = (
            db.query(models.Match)
            .filter(
                models.Match.lost_item_id == lost.item_id,
                models.Match.found_item_id == found.item_id,
            )
            .first()
        )

        score, sim, reasons = ai.calculate_match(lost, found, lost_f, found_f)
        if score >= 0.2:
            if existing:
                existing.image_similarity = sim
                existing.total_score = score
                existing.match_reason = reasons
            else:
                db.add(
                    models.Match(
                        lost_item_id=lost.item_id,
                        found_item_id=found.item_id,
                        image_similarity=sim,
                        total_score=score,
                        match_reason=reasons,
                    )
                )
        elif existing:
            db.delete(existing)

    db.commit()


def permanently_delete_item(db: Session, item: models.Item):
    """アイテム本体と関連データ（AIマッチング・特徴量・返却申請・チャット・画像ファイル）を完全削除"""
    db.query(models.Match).filter(
        (models.Match.lost_item_id == item.item_id)
        | (models.Match.found_item_id == item.item_id)
    ).delete(synchronize_session=False)

    db.query(models.ItemFeature).filter(
        models.ItemFeature.item_id == item.item_id
    ).delete(synchronize_session=False)

    reqs = db.query(models.ReturnRequest).filter(models.ReturnRequest.item_id == item.item_id).all()
    for r in reqs:
        db.query(models.ReturnMessage).filter(
            models.ReturnMessage.request_id == r.request_id
        ).delete(synchronize_session=False)
        db.delete(r)

    if item.image_path and not item.image_path.startswith("data:") and os.path.exists(item.image_path):
        try:
            os.remove(item.image_path)
        except OSError:
            pass

    db.delete(item)


async def cleanup_expired_resolved_items():
    """バックグラウンドで定期実行：受け取り完了から一定時間経過した投稿を自動削除"""
    while True:
        try:
            db = SessionLocal()
            try:
                cutoff = datetime.utcnow() - timedelta(minutes=AUTO_DELETE_AFTER_MINUTES)
                expired_items = (
                    db.query(models.Item)
                    .filter(
                        models.Item.status == "RESOLVED",
                        models.Item.resolved_at.isnot(None),
                        models.Item.resolved_at <= cutoff,
                    )
                    .all()
                )
                if expired_items:
                    for item in expired_items:
                        print(f"[AUTO-DELETE] 受け取り完了から{AUTO_DELETE_AFTER_MINUTES}分経過のため削除: {item.public_id}")
                        permanently_delete_item(db, item)
                    db.commit()
            finally:
                db.close()
        except Exception as e:
            print(f"[AUTO-DELETE ERROR] {e}")

        await asyncio.sleep(30)


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(cleanup_expired_resolved_items())
    yield
    task.cancel()


app = FastAPI(title="FIND IT API", lifespan=lifespan)

# JWT認証の設定
security = HTTPBearer(auto_error=False)


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
):
    if credentials is None:
        raise HTTPException(status_code=401, detail="ログインが必要です")

    token = credentials.credentials
    payload = auth.verify_access_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="認証情報が無効または期限切れです")

    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id.isdigit():
        raise HTTPException(status_code=401, detail="認証情報が正しくありません")

    user = db.query(models.User).filter(models.User.user_id == int(user_id)).first()
    if not user:
        raise HTTPException(status_code=401, detail="ユーザーが見つかりません")

    return user


# CORS設定
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 互換用：ローカルアップロードディレクトリの静的ファイル公開
UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")


# -----------------------------
# 初回起動時サンプルデータ投入・最新化（テスト・デモ用）
# -----------------------------
def seed_initial_data():
    db = SessionLocal()
    try:
        demo_email = "station-desk@findit.example.com"
        demo_user = db.query(models.User).filter(models.User.email == demo_email).first()
        if not demo_user:
            demo_user = models.User(
                name="岡山駅 遺失物取扱窓口（サンプル）",
                email=demo_email,
                password_hash="demo1234",
                role="USER",
            )
            db.add(demo_user)
            db.commit()
            db.refresh(demo_user)

        now = datetime.now()
        samples = [
            {
                "public_id": "FOUND-SAMPLE-0001",
                "name": "黒色の二つ折りレザー財布",
                "category": "財布",
                "color": "黒",
                "description": "改札付近のベンチで拾得し、交番へ届け出済みです。受け取り時は本人確認が必要です。",
                "event_datetime": now - timedelta(hours=5),
                "location": "岡山駅 中央改札付近",
                "police_station": "岡山駅前交番",
            },
            {
                "public_id": "FOUND-SAMPLE-0002",
                "name": "白色のワイヤレスイヤホンケース",
                "category": "イヤホン・電子機器",
                "color": "白",
                "description": "透明の保護カバーが付いたワイヤレスイヤホンです。",
                "event_datetime": now - timedelta(days=1, hours=2),
                "location": "イオンモール岡山 1F",
                "police_station": None,
            },
            {
                "public_id": "FOUND-SAMPLE-0003",
                "name": "青いキーホルダー付きの鍵束",
                "category": "鍵",
                "color": "青",
                "description": "鍵が2本と青いアクリルキーホルダーが付いています。交番へ届け出済みです。",
                "event_datetime": now - timedelta(days=2),
                "location": "岡山大学 津島キャンパス 図書館前",
                "police_station": "岡山西警察署 津島交番",
            },
        ]

        for s in samples:
            existing = db.query(models.Item).filter(models.Item.public_id == s["public_id"]).first()
            if existing:
                existing.name = s["name"]
                existing.category = s["category"]
                existing.color = s["color"]
                existing.description = s["description"]
                existing.location = s["location"]
                existing.police_station = s["police_station"]
            else:
                db.add(
                    models.Item(
                        public_id=s["public_id"],
                        user_id=demo_user.user_id,
                        item_type="FOUND",
                        name=s["name"],
                        category=s["category"],
                        color=s["color"],
                        description=s["description"],
                        event_datetime=s["event_datetime"],
                        location=s["location"],
                        police_station=s["police_station"],
                        status="ACTIVE",
                    )
                )
        db.commit()
    finally:
        db.close()


seed_initial_data()


# -----------------------------
# Pydantic リクエストスキーマ
# -----------------------------
class UserRegister(BaseModel):
    name: str
    email: str
    password: str


class UserLogin(BaseModel):
    email: str
    password: str


class StatusUpdate(BaseModel):
    status: str
    user_id: Optional[int] = None


class ReturnRequestCreate(BaseModel):
    requester_user_id: int
    contact_method: str
    preferred_datetime: Optional[str] = None
    preferred_location: Optional[str] = None
    message: str


class ReturnRequestStatusUpdate(BaseModel):
    status: str  # APPROVED / COMPLETED / REJECTED
    user_id: int


class ReturnMessageCreate(BaseModel):
    sender_user_id: int
    message_text: str


def find_item_by_identifier(db: Session, identifier: str):
    """public_id（文字列）または item_id（整数）のどちらでもアイテムを検索"""
    item = db.query(models.Item).filter(models.Item.public_id == identifier).first()
    if not item and identifier.isdigit():
        item = db.query(models.Item).filter(models.Item.item_id == int(identifier)).first()
    return item


# -----------------------------
# 認証エンドポイント
# -----------------------------
def _issue_and_send_otp(db: Session, user: models.User, purpose: str) -> None:
    db.query(models.Otp).filter(
        models.Otp.user_id == user.user_id,
        models.Otp.is_used == False,
    ).update({"is_used": True})

    otp_code = f"{random.randint(0, 999999):06d}"
    new_otp = models.Otp(
        user_id=user.user_id,
        otp_code=otp_code,
        expires_at=datetime.utcnow() + timedelta(minutes=10),
        is_used=False,
    )
    db.add(new_otp)
    db.commit()

    try:
        send_otp_email(
            to_email=user.email,
            username=user.name,
            otp_code=otp_code,
            purpose=purpose,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"認証メールの送信に失敗しました: {str(e)}")


@app.post("/api/v1/auth/register")
def register_user(user: UserRegister, db: Session = Depends(get_db)):
    existing = db.query(models.User).filter(models.User.email == user.email).first()
    if existing:
        raise HTTPException(status_code=400, detail="このメールアドレスは既に登録されています")

    new_user = models.User(
        name=user.name,
        email=user.email,
        password_hash=user.password,
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    _issue_and_send_otp(db, new_user, purpose="新規登録")

    return {
        "status": "OTP_REQUIRED",
        "userId": new_user.user_id,
        "message": "6桁の認証コードをメールで送信しました。",
    }


@app.post("/api/v1/auth/login")
def login_user(user: UserLogin, db: Session = Depends(get_db)):
    db_user = db.query(models.User).filter(models.User.email == user.email).first()
    if not db_user:
        raise HTTPException(status_code=401, detail="メールアドレスまたはパスワードが正しくありません")

    is_valid = False
    if db_user.password_hash == user.password:
        is_valid = True
    else:
        try:
            is_valid = auth.verify_password(user.password, db_user.password_hash)
        except Exception:
            is_valid = False

    if not is_valid:
        raise HTTPException(status_code=401, detail="メールアドレスまたはパスワードが正しくありません")

    _issue_and_send_otp(db, db_user, purpose="ログイン")

    return {
        "status": "OTP_REQUIRED",
        "userId": db_user.user_id,
        "message": "6桁の認証コードをメールで送信しました。",
    }


@app.post("/api/v1/auth/verify-otp")
def verify_otp(verify_in: schemas.OtpVerifyRequest, db: Session = Depends(get_db)):
    otp = db.query(models.Otp).filter(
        models.Otp.user_id == verify_in.userId,
        models.Otp.otp_code == verify_in.otpCode,
        models.Otp.is_used == False,
        models.Otp.expires_at > datetime.utcnow()
    ).first()

    if not otp:
        raise HTTPException(400, "ERR-4011: 認証コードが無効または期限切れです")

    otp.is_used = True
    db.commit()

    user = db.query(models.User).filter(models.User.user_id == verify_in.userId).first()
    token = auth.create_access_token({"sub": str(user.user_id), "email": user.email})
    return {
        "status": "SUCCESS",
        "accessToken": token,
        "tokenType": "bearer",
        "user": {"id": user.user_id, "name": user.name}
    }


@app.put("/api/v1/auth/users/{user_id}")
def update_user(user_id: int, user_in: schemas.UserUpdateRequest, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.user_id == user_id).first()
    if not user:
        raise HTTPException(404, "ERR-4040: ユーザーが見つかりません")

    if user_in.name is not None:
        trimmed_name = user_in.name.strip()
        if not trimmed_name:
            raise HTTPException(400, "表示名を入力してください")
        user.name = trimmed_name

    if user_in.email is not None and user_in.email != user.email:
        existing = db.query(models.User).filter(
            models.User.email == user_in.email,
            models.User.user_id != user_id
        ).first()
        if existing:
            raise HTTPException(400, "ERR-4001: このメールアドレスは既に使用されています")
        user.email = user_in.email

    if user_in.password is not None and user_in.password != "":
        if len(user_in.password) < 6:
            raise HTTPException(400, "パスワードは6文字以上で入力してください")
        user.password_hash = auth.hash_password(user_in.password)

    db.commit()
    db.refresh(user)

    return {
        "status": "SUCCESS",
        "message": "アカウント情報を更新しました",
        "user": {
            "id": user.user_id,
            "name": user.name,
            "email": user.email
        }
    }


@app.delete("/api/v1/auth/withdraw/{user_id}")
def withdraw_user(
    user_id: int,
    current_user: models.User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    if user_id != current_user.user_id:
        raise HTTPException(status_code=403, detail="他のユーザーのアカウントは削除できません")

    user = current_user
    db.query(models.Otp).filter(models.Otp.user_id == user_id).delete()

    user_items = db.query(models.Item).filter(models.Item.user_id == user_id).all()
    for item in user_items:
        permanently_delete_item(db, item)

    db.delete(user)
    db.commit()
    return {"status": "SUCCESS", "message": "退会処理が完了しました"}


# -----------------------------
# アイテム登録 ＆ AIマッチング実行
# -----------------------------
@app.post("/api/v1/items")
async def create_item(
    user_id: Optional[int] = Form(None),
    item_type: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
    color: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    event_datetime: str = Form(...),
    location: str = Form(...),
    latitude: Optional[str] = Form(None),
    longitude: Optional[str] = Form(None),
    police_station: Optional[str] = Form(None),
    image: Optional[UploadFile] = File(None),
    db: Session = Depends(get_db),
):
    if user_id is None:
        raise HTTPException(status_code=400, detail="ユーザーIDが必要です")

    today_str = datetime.now().strftime("%Y%m%d")
    prefix = f"{item_type}-{today_str}-"
    count = db.query(models.Item).filter(models.Item.public_id.like(f"{prefix}%")).count()
    public_id = f"{prefix}{count + 1:04d}"

    try:
        parsed_dt = datetime.fromisoformat(event_datetime)
    except ValueError:
        raise HTTPException(status_code=400, detail="日時の形式が不正です")

    image_path = None
    embedding_json = None
    if image and image.filename:
        image_bytes = await image.read()
        if image_bytes:
            image_path = encode_image_to_data_url(image_bytes)
            embedding_json = ai.extract_hsv_features(image_bytes)

    clean_police = police_station.strip() if police_station and police_station.strip() else None
    lat_val = float(latitude) if latitude not in (None, "") else None
    lng_val = float(longitude) if longitude not in (None, "") else None

    new_item = models.Item(
        public_id=public_id,
        user_id=user_id,
        item_type=item_type,
        name=name,
        category=category,
        color=color,
        description=description,
        event_datetime=parsed_dt,
        location=location,
        latitude=lat_val,
        longitude=lng_val,
        police_station=clean_police,
        image_path=image_path,
        status="ACTIVE",
    )
    db.add(new_item)
    db.commit()
    db.refresh(new_item)

    feat = None
    if embedding_json:
        feat = models.ItemFeature(item_id=new_item.item_id, embedding_json=embedding_json)
        db.add(feat)
        db.commit()
        db.refresh(feat)

    # 反対種別の ACTIVE アイテムとAIマッチング
    run_matching_for_item(db, new_item, feat)

    return {
        "item_id": new_item.item_id,
        "public_id": new_item.public_id,
        "police_station": new_item.police_station,
        "image_url": format_image_url(new_item.image_path),
        "message": "登録とAIマッチングが完了しました",
    }


# -----------------------------
# ユーザー別登録アイテム一覧取得（マイページ・AIマッチング選択画面用）
# -----------------------------
@app.get("/api/v1/users/{user_id}/items")
def get_user_items(user_id: int, db: Session = Depends(get_db)):
    items = (
        db.query(models.Item)
        .filter(models.Item.user_id == user_id)
        .order_by(models.Item.event_datetime.desc())
        .all()
    )
    return [serialize_item(item) for item in items]


# -----------------------------
# ユーザー別返却手続き・チャット一覧取得（マイページ用）
# -----------------------------
@app.get("/api/v1/users/{user_id}/return-requests")
def get_user_return_requests(user_id: int, db: Session = Depends(get_db)):
    """ユーザーの進行中・過去の返却手続き一覧（届いた申請 OWNER / 自分が申請した案件 REQUESTER）を取得"""
    reqs = (
        db.query(models.ReturnRequest)
        .filter(
            (models.ReturnRequest.owner_user_id == user_id)
            | (models.ReturnRequest.requester_user_id == user_id)
        )
        .order_by(models.ReturnRequest.created_at.desc())
        .all()
    )

    results = []
    for r in reqs:
        item = db.query(models.Item).filter(models.Item.item_id == r.item_id).first()
        if not item:
            continue

        role = "OWNER" if r.owner_user_id == user_id else "REQUESTER"
        results.append({
            "request_id": r.request_id,
            "item_id": r.item_id,
            "public_id": item.public_id,
            "item_name": item.name,
            "role": role,
            "contact_method": r.contact_method,
            "preferred_datetime": r.preferred_datetime,
            "preferred_location": r.preferred_location,
            "proof_message": r.proof_message,
            "status": r.status,
            "created_at": r.created_at.isoformat(),
        })

    return results


# -----------------------------
# 拾得物（または落し物）の一覧・検索API
# -----------------------------
@app.get("/api/v1/items")
def search_items(
    item_type: Optional[str] = "FOUND",
    keyword: Optional[str] = None,
    category: Optional[str] = None,
    location: Optional[str] = None,
    color: Optional[str] = None,
    status: Optional[str] = "ACTIVE",
    user_id: Optional[int] = None,
    exclude_user_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    query = db.query(models.Item)

    if item_type and item_type != "ALL":
        query = query.filter(models.Item.item_type == item_type)

    if user_id is not None:
        query = query.filter(models.Item.user_id == user_id)

    if exclude_user_id is not None:
        query = query.filter(models.Item.user_id != exclude_user_id)

    if status and status != "ALL":
        query = query.filter(models.Item.status == status)

    if category and category != "ALL":
        query = query.filter(models.Item.category == category)

    if location:
        query = query.filter(models.Item.location.contains(location))

    if color:
        query = query.filter(models.Item.color.contains(color))

    if keyword:
        kw = f"%{keyword}%"
        query = query.filter(
            (models.Item.name.like(kw))
            | (models.Item.description.like(kw))
            | (models.Item.location.like(kw))
            | (models.Item.color.like(kw))
        )

    items = query.order_by(models.Item.event_datetime.desc()).all()
    results = [serialize_item(item) for item in items]

    return {"total": len(results), "items": results}


# -----------------------------
# マッチング結果取得 ＆ 再照合
# -----------------------------
@app.post("/api/v1/items/{item_identifier}/matches/recalculate")
def recalculate_item_matches(item_identifier: str, db: Session = Depends(get_db)):
    target = find_item_by_identifier(db, item_identifier)
    if not target:
        raise HTTPException(status_code=404, detail="対象のアイテムが見つかりません")

    run_matching_for_item(db, target)
    return get_item_matches(item_identifier, db)


@app.get("/api/v1/items/{item_identifier}/matches")
def get_item_matches(item_identifier: str, db: Session = Depends(get_db)):
    target = find_item_by_identifier(db, item_identifier)
    if not target:
        raise HTTPException(status_code=404, detail="対象のアイテムが見つかりません")

    if target.item_type == "LOST":
        matches = (
            db.query(models.Match)
            .filter(models.Match.lost_item_id == target.item_id)
            .order_by(models.Match.total_score.desc())
            .all()
        )
    else:
        matches = (
            db.query(models.Match)
            .filter(models.Match.found_item_id == target.item_id)
            .order_by(models.Match.total_score.desc())
            .all()
        )

    # マッチ履歴が0件の場合、既存データ同士で自動照合を1回実行
    if not matches:
        run_matching_for_item(db, target)
        if target.item_type == "LOST":
            matches = (
                db.query(models.Match)
                .filter(models.Match.lost_item_id == target.item_id)
                .order_by(models.Match.total_score.desc())
                .all()
            )
        else:
            matches = (
                db.query(models.Match)
                .filter(models.Match.found_item_id == target.item_id)
                .order_by(models.Match.total_score.desc())
                .all()
            )

    candidates = []
    for m in matches:
        cand_id = m.found_item_id if target.item_type == "LOST" else m.lost_item_id
        cand = db.query(models.Item).filter(models.Item.item_id == cand_id).first()
        if not cand or cand.status != "ACTIVE":
            continue

        try:
            reasons_list = json.loads(m.match_reason) if m.match_reason else []
        except Exception:
            reasons_list = [m.match_reason] if m.match_reason else []

        img_url = format_image_url(cand.image_path)
        candidates.append({
            "item_id": cand.item_id,
            "itemId": cand.item_id,
            "public_id": cand.public_id,
            "publicId": cand.public_id,
            "item_type": cand.item_type,
            "name": cand.name,
            "category": cand.category,
            "color": cand.color,
            "description": cand.description,
            "event_datetime": cand.event_datetime.isoformat(),
            "eventDatetime": cand.event_datetime.isoformat(),
            "location": cand.location,
            "latitude": float(cand.latitude) if getattr(cand, "latitude", None) is not None else None,
            "longitude": float(cand.longitude) if getattr(cand, "longitude", None) is not None else None,
            "police_station": cand.police_station,
            "status": cand.status,
            "image_url": img_url,
            "imageUrl": img_url,
            "total_score": round(float(m.total_score) * 100),
            "totalScore": float(m.total_score),
            "image_similarity": round(float(m.image_similarity or 0) * 100),
            "imageSimilarity": float(m.image_similarity or 0),
            "reasons": reasons_list,
            "matchReasons": reasons_list,
        })

    return {
        "target_item": {
            "item_id": target.item_id,
            "public_id": target.public_id,
            "item_type": target.item_type,
            "name": target.name,
            "category": target.category,
            "color": target.color,
            "event_datetime": target.event_datetime.isoformat(),
            "location": target.location,
            "police_station": target.police_station,
            "image_url": format_image_url(target.image_path),
        },
        "matches": candidates,
    }


# -----------------------------
# アイテム詳細取得・ステータス更新・削除
# -----------------------------
@app.get("/api/v1/items/{item_identifier}")
def get_item_detail(item_identifier: str, db: Session = Depends(get_db)):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    data = serialize_item(item)
    data["auto_delete_minutes"] = AUTO_DELETE_AFTER_MINUTES
    return data


@app.patch("/api/v1/items/{item_identifier}/status")
def update_item_status(
    item_identifier: str,
    payload: StatusUpdate,
    db: Session = Depends(get_db),
):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    if payload.user_id is not None and item.user_id != payload.user_id:
        raise HTTPException(status_code=403, detail="自分が登録したアイテムのみステータスを更新できます")

    item.status = payload.status
    if payload.status == "RESOLVED":
        item.resolved_at = datetime.utcnow()
    else:
        item.resolved_at = None

    db.commit()
    db.refresh(item)

    return {
        "item_id": item.item_id,
        "public_id": item.public_id,
        "status": item.status,
        "resolved_at": item.resolved_at.isoformat() if item.resolved_at else None,
        "message": "ステータスを更新しました",
    }


@app.delete("/api/v1/items/{item_identifier}")
def delete_item(
    item_identifier: str,
    user_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    if user_id is not None and item.user_id != user_id:
        raise HTTPException(status_code=403, detail="自分が登録したアイテムのみ削除できます")

    deleted_public_id = item.public_id
    permanently_delete_item(db, item)
    db.commit()

    return {
        "public_id": deleted_public_id,
        "publicId": deleted_public_id,
        "message": "アイテムを削除しました",
    }


# -----------------------------
# 返却手続き申請 ＆ チャット連携API（本番DB永続化）
# -----------------------------
@app.post("/api/v1/items/{item_identifier}/return-requests")
def create_return_request(
    item_identifier: str,
    payload: ReturnRequestCreate,
    db: Session = Depends(get_db),
):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    if item.user_id == payload.requester_user_id:
        raise HTTPException(status_code=400, detail="自分の投稿には返却申請できません")

    existing = (
        db.query(models.ReturnRequest)
        .filter(
            models.ReturnRequest.item_id == item.item_id,
            models.ReturnRequest.requester_user_id == payload.requester_user_id,
        )
        .first()
    )
    if existing:
        return {
            "request_id": existing.request_id,
            "public_id": item.public_id,
            "contact_method": existing.contact_method,
            "preferred_datetime": existing.preferred_datetime,
            "preferred_location": existing.preferred_location,
            "proof_message": existing.proof_message,
            "status": existing.status,
            "message": "すでに返却手続きを申請済みです",
        }

    new_req = models.ReturnRequest(
        item_id=item.item_id,
        requester_user_id=payload.requester_user_id,
        owner_user_id=item.user_id,
        contact_method=payload.contact_method,
        preferred_datetime=payload.preferred_datetime,
        preferred_location=payload.preferred_location,
        proof_message=payload.message,
        status="PENDING",
    )
    db.add(new_req)
    db.commit()
    db.refresh(new_req)

    return {
        "request_id": new_req.request_id,
        "public_id": item.public_id,
        "contact_method": new_req.contact_method,
        "preferred_datetime": new_req.preferred_datetime,
        "preferred_location": new_req.preferred_location,
        "proof_message": new_req.proof_message,
        "status": new_req.status,
        "message": "返却手続きの申請を受け付けました",
    }


@app.get("/api/v1/items/{item_identifier}/return-requests")
def get_item_return_requests(
    item_identifier: str,
    user_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    query = db.query(models.ReturnRequest).filter(models.ReturnRequest.item_id == item.item_id)
    if user_id is not None and item.user_id != user_id:
        query = query.filter(models.ReturnRequest.requester_user_id == user_id)

    reqs = query.order_by(models.ReturnRequest.created_at.desc()).all()
    results = []
    for r in reqs:
        req_user = db.query(models.User).filter(models.User.user_id == r.requester_user_id).first()
        owner_user = db.query(models.User).filter(models.User.user_id == r.owner_user_id).first()
        results.append({
            "request_id": r.request_id,
            "item_id": r.item_id,
            "public_id": item.public_id,
            "requester_user_id": r.requester_user_id,
            "requester_name": req_user.name if req_user else "申請ユーザー",
            "owner_user_id": r.owner_user_id,
            "owner_name": owner_user.name if owner_user else "登録ユーザー",
            "contact_method": r.contact_method,
            "preferred_datetime": r.preferred_datetime,
            "preferred_location": r.preferred_location,
            "proof_message": r.proof_message,
            "status": r.status,
            "created_at": r.created_at.isoformat(),
        })
    return results


@app.patch("/api/v1/return-requests/{request_id}/status")
def update_return_request_status(
    request_id: int,
    payload: ReturnRequestStatusUpdate,
    db: Session = Depends(get_db),
):
    req = db.query(models.ReturnRequest).filter(models.ReturnRequest.request_id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="返却申請が見つかりません")

    if req.owner_user_id != payload.user_id and req.requester_user_id != payload.user_id:
        raise HTTPException(status_code=403, detail="操作権限がありません")

    req.status = payload.status
    if payload.status == "COMPLETED":
        item = db.query(models.Item).filter(models.Item.item_id == req.item_id).first()
        if item:
            item.status = "RESOLVED"
            item.resolved_at = datetime.utcnow()

    db.commit()
    db.refresh(req)

    return {
        "request_id": req.request_id,
        "status": req.status,
        "message": "申請ステータスを更新しました",
    }


@app.get("/api/v1/return-requests/{request_id}/messages")
def get_return_messages(request_id: int, db: Session = Depends(get_db)):
    req = db.query(models.ReturnRequest).filter(models.ReturnRequest.request_id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="返却申請が見つかりません")

    msgs = (
        db.query(models.ReturnMessage)
        .filter(models.ReturnMessage.request_id == request_id)
        .order_by(models.ReturnMessage.created_at.asc())
        .all()
    )
    results = []
    for m in msgs:
        sender = db.query(models.User).filter(models.User.user_id == m.sender_user_id).first()
        results.append({
            "message_id": m.message_id,
            "request_id": m.request_id,
            "sender_user_id": m.sender_user_id,
            "sender_name": sender.name if sender else "ユーザー",
            "message_text": m.message_text,
            "created_at": m.created_at.isoformat(),
        })
    return results


@app.post("/api/v1/return-requests/{request_id}/messages")
def create_return_message(
    request_id: int,
    payload: ReturnMessageCreate,
    db: Session = Depends(get_db),
):
    req = db.query(models.ReturnRequest).filter(models.ReturnRequest.request_id == request_id).first()
    if not req:
        raise HTTPException(status_code=404, detail="返却申請が見つかりません")

    if req.owner_user_id != payload.sender_user_id and req.requester_user_id != payload.sender_user_id:
        raise HTTPException(status_code=403, detail="メッセージの送信権限がありません")

    new_msg = models.ReturnMessage(
        request_id=request_id,
        sender_user_id=payload.sender_user_id,
        message_text=payload.message_text,
    )
    db.add(new_msg)
    db.commit()
    db.refresh(new_msg)

    sender = db.query(models.User).filter(models.User.user_id == payload.sender_user_id).first()
    return {
        "message_id": new_msg.message_id,
        "request_id": new_msg.request_id,
        "sender_user_id": new_msg.sender_user_id,
        "sender_name": sender.name if sender else "ユーザー",
        "message_text": new_msg.message_text,
        "created_at": new_msg.created_at.isoformat(),
    }