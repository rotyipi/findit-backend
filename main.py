import os
import uuid
import json
from datetime import datetime
from typing import Optional

from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy.orm import Session

import models
import ai
from database import engine, get_db

# DBテーブルの自動作成
models.Base.metadata.create_all(bind=engine)

app = FastAPI(title="FIND IT API")

# CORS設定
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 画像アップロード保存ディレクトリの作成と静的ファイル公開
UPLOAD_DIR = "uploads"
os.makedirs(UPLOAD_DIR, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")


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


def find_item_by_identifier(db: Session, identifier: str):
    """public_id（文字列）または item_id（整数）のどちらでもアイテムを検索"""
    item = db.query(models.Item).filter(models.Item.public_id == identifier).first()
    if not item and identifier.isdigit():
        item = db.query(models.Item).filter(models.Item.item_id == int(identifier)).first()
    return item


# -----------------------------
# 認証エンドポイント
# -----------------------------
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

    return {
        "user_id": new_user.user_id,
        "name": new_user.name,
        "email": new_user.email,
    }


@app.post("/api/v1/auth/login")
def login_user(user: UserLogin, db: Session = Depends(get_db)):
    db_user = (
        db.query(models.User)
        .filter(models.User.email == user.email, models.User.password_hash == user.password)
        .first()
    )
    if not db_user:
        raise HTTPException(status_code=401, detail="メールアドレスまたはパスワードが正しくありません")

    return {
        "user_id": db_user.user_id,
        "name": db_user.name,
        "email": db_user.email,
    }


# -----------------------------
# アイテム登録 ＆ AIマッチング実行
# -----------------------------
@app.post("/api/v1/items")
async def create_item(
    user_id: int = Form(...),
    item_type: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
    color: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    event_datetime: str = Form(...),
    location: str = Form(...),
    image: Optional[UploadFile] = File(None),
    db: Session = Depends(get_db),
):
    # public_id の採番（例: FOUND-20261126-0001）
    today_str = datetime.now().strftime("%Y%m%d")
    prefix = f"{item_type}-{today_str}-"
    count = db.query(models.Item).filter(models.Item.public_id.like(f"{prefix}%")).count()
    public_id = f"{prefix}{count + 1:04d}"

    try:
        parsed_dt = datetime.fromisoformat(event_datetime)
    except ValueError:
        raise HTTPException(status_code=400, detail="日時の形式が不正です")

    # 画像の保存とHSV特徴抽出
    image_path = None
    embedding_json = None
    if image and image.filename:
        image_bytes = await image.read()
        if image_bytes:
            safe_name = f"{uuid.uuid4()}_{os.path.basename(image.filename)}"
            save_path = os.path.join(UPLOAD_DIR, safe_name)
            with open(save_path, "wb") as f:
                f.write(image_bytes)
            image_path = f"{UPLOAD_DIR}/{safe_name}"
            embedding_json = ai.extract_hsv_features(image_bytes)

    # item_id は DB の AUTO_INCREMENT に任せ、public_id に文字列IDを保存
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
    opp_type = "FOUND" if item_type == "LOST" else "LOST"
    opp_items = (
        db.query(models.Item)
        .filter(models.Item.item_type == opp_type, models.Item.status == "ACTIVE")
        .all()
    )

    for opp in opp_items:
        if (
            opp.category != new_item.category
            and new_item.category != "その他"
            and opp.category != "その他"
        ):
            continue

        opp_feat = (
            db.query(models.ItemFeature)
            .filter(models.ItemFeature.item_id == opp.item_id)
            .first()
        )
        lost = new_item if item_type == "LOST" else opp
        found = opp if item_type == "LOST" else new_item
        lost_f = feat if item_type == "LOST" else opp_feat
        found_f = opp_feat if item_type == "LOST" else feat

        score, sim, reasons = ai.calculate_match(lost, found, lost_f, found_f)
        if score >= 0.2:
            match_rec = models.Match(
                lost_item_id=lost.item_id,
                found_item_id=found.item_id,
                image_similarity=sim,
                total_score=score,
                match_reason=reasons,
            )
            db.merge(match_rec)

    db.commit()

    return {
        "item_id": new_item.item_id,
        "public_id": new_item.public_id,
        "message": "登録とAIマッチングが完了しました",
    }


# -----------------------------
# マッチング結果取得
# -----------------------------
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

        candidates.append({
            "item_id": cand.item_id,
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
            "image_url": f"http://127.0.0.1:8000/{cand.image_path}" if cand.image_path else None,
            "imageUrl": f"http://127.0.0.1:8000/{cand.image_path}" if cand.image_path else None,
            "total_score": round(m.total_score * 100),
            "totalScore": m.total_score,
            "image_similarity": round(m.image_similarity * 100),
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
            "image_url": f"http://127.0.0.1:8000/{target.image_path}" if target.image_path else None,
        },
        "matches": candidates,
    }


# -----------------------------
# アイテム詳細取得 ＆ ステータス更新
# -----------------------------
@app.get("/api/v1/items/{item_identifier}")
def get_item_detail(item_identifier: str, db: Session = Depends(get_db)):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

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
        "status": item.status,
        "image_url": f"http://127.0.0.1:8000/{item.image_path}" if item.image_path else None,
    }


@app.patch("/api/v1/items/{item_identifier}/status")
def update_item_status(
    item_identifier: str,
    payload: StatusUpdate,
    db: Session = Depends(get_db),
):
    item = find_item_by_identifier(db, item_identifier)
    if not item:
        raise HTTPException(status_code=404, detail="アイテムが見つかりません")

    item.status = payload.status
    db.commit()
    db.refresh(item)

    return {
        "item_id": item.item_id,
        "public_id": item.public_id,
        "status": item.status,
        "message": "ステータスを更新しました",
    }


# -----------------------------
# ユーザー別登録アイテム一覧取得
# -----------------------------
@app.get("/api/v1/users/{user_id}/items")
def get_user_items(user_id: int, db: Session = Depends(get_db)):
    items = (
        db.query(models.Item)
        .filter(models.Item.user_id == user_id)
        .order_by(models.Item.created_at.desc())
        .all()
    )
    results = []
    for item in items:
        results.append({
            "item_id": item.item_id,
            "public_id": item.public_id,
            "item_type": item.item_type,
            "name": item.name,
            "category": item.category,
            "color": item.color,
            "location": item.location,
            "event_datetime": item.event_datetime.isoformat(),
            "status": item.status,
            "image_url": f"http://127.0.0.1:8000/{item.image_path}" if item.image_path else None,
        })
    return results