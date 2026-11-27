from fastapi import FastAPI, Depends, HTTPException, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session
from datetime import datetime, timedelta
import os, uuid, json

from database import get_db, engine, Base
import models, schemas, auth, ai
from email_utils import send_otp_email
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials


Base.metadata.create_all(bind=engine)
app = FastAPI(title="FIND IT API")


# JWT認証の設定
security = HTTPBearer(auto_error=False)


# ログイン中のユーザーを取得する
def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
):
    # トークンが送られていない場合
    if credentials is None:
        raise HTTPException(
            status_code=401,
            detail="ログインが必要です"
        )

    # JWTを検証する
    token = credentials.credentials
    payload = auth.verify_access_token(token)

    if not payload:
        raise HTTPException(
            status_code=401,
            detail="認証情報が無効または期限切れです"
        )

    # トークンからユーザーIDを取得
    user_id = payload.get("sub")

    if not isinstance(user_id, str) or not user_id.isdigit():
        raise HTTPException(
            status_code=401,
            detail="認証情報が正しくありません"
        )

    # DBからユーザーを取得
    user = db.query(models.User).filter(
        models.User.user_id == int(user_id)
    ).first()

    if not user:
        raise HTTPException(
            status_code=401,
            detail="ユーザーが見つかりません"
        )

    return user


app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# 開発終了後、公開するときは上のコードをこのコメントのコードに変更すること。
#app.add_middleware(
#    CORSMiddleware,
#    allow_origins=[
#        "http://127.0.0.1:5500"
#    ],
#    allow_credentials=False,
#    allow_methods=["*"],
#    allow_headers=["*"],
#)

os.makedirs("uploads", exist_ok=True)


@app.post("/api/v1/auth/register")
def register(user_in: schemas.UserRegister, db: Session = Depends(get_db)):
    if db.query(models.User).filter(models.User.email == user_in.email).first():
        raise HTTPException(400, "ERR-4001: メールアドレスが既に登録されています")

    user = models.User(
        email=user_in.email,
        password_hash=auth.hash_password(user_in.password),
        name=user_in.name
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    otp_code = auth.generate_otp()
    otp_entry = models.Otp(
        user_id=user.user_id,
        otp_code=otp_code,
        expires_at=datetime.utcnow() + timedelta(minutes=5)
    )
    db.add(otp_entry)
    db.commit()

    try:
        send_otp_email(user.email, user.name, otp_code, purpose="新規登録")
    except Exception as e:
        print(f"[MAIL ERROR] {e}")
        raise HTTPException(500, "認証メールの送信に失敗しました。メール送信設定を確認してください。")

    return {
        "status": "OTP_REQUIRED",
        "userId": user.user_id,
        "message": "入力されたメールアドレスに6桁の認証コードを送信しました"
    }


@app.post("/api/v1/auth/login")
def login(login_in: schemas.LoginRequest, db: Session = Depends(get_db)):
    user = db.query(models.User).filter(models.User.email == login_in.email).first()
    if not user or not auth.verify_password(login_in.password, user.password_hash):
        raise HTTPException(401, "ERR-4010: メールアドレスまたはパスワードが正しくありません")

    otp_code = auth.generate_otp()
    otp_entry = models.Otp(
        user_id=user.user_id,
        otp_code=otp_code,
        expires_at=datetime.utcnow() + timedelta(minutes=5)
    )
    db.add(otp_entry)
    db.commit()

    try:
        send_otp_email(user.email, user.name, otp_code, purpose="ログイン")
    except Exception as e:
        print(f"[MAIL ERROR] {e}")
        raise HTTPException(500, "認証メールの送信に失敗しました。メール送信設定を確認してください。")

    return {
        "status": "OTP_REQUIRED",
        "userId": user.user_id,
        "message": "登録メールアドレスに認証コードを送信しました"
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

    # 表示名の更新
    if user_in.name is not None:
        trimmed_name = user_in.name.strip()
        if not trimmed_name:
            raise HTTPException(400, "表示名を入力してください")
        user.name = trimmed_name

    # メールアドレスの更新（重複チェック付き）
    if user_in.email is not None and user_in.email != user.email:
        existing = db.query(models.User).filter(
            models.User.email == user_in.email,
            models.User.user_id != user_id
        ).first()
        if existing:
            raise HTTPException(400, "ERR-4001: このメールアドレスは既に使用されています")
        user.email = user_in.email

    # パスワードの更新（入力があった場合のみハッシュ化して上書き）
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
    # 自分以外のユーザーは退会させられない
    if user_id != current_user.user_id:
        raise HTTPException(
            status_code=403,
            detail="他のユーザーのアカウントは削除できません"
        )

    user = current_user

    if not user:
        raise HTTPException(404, "ERR-4040: ユーザーが見つかりません")

    # 1. OTP履歴を削除
    db.query(models.Otp).filter(models.Otp.user_id == user_id).delete()

    # 2. ユーザーが登録したアイテム・特徴量・マッチング結果・画像ファイルを削除
    user_items = db.query(models.Item).filter(models.Item.user_id == user_id).all()
    for item in user_items:
        db.query(models.Match).filter(
            (models.Match.lost_item_id == item.item_id) |
            (models.Match.found_item_id == item.item_id)
        ).delete(synchronize_session=False)
        db.query(models.ItemFeature).filter(models.ItemFeature.item_id == item.item_id).delete()

        if item.image_path and os.path.exists(item.image_path):
            try:
                os.remove(item.image_path)
            except OSError:
                pass

        db.delete(item)

    # 3. ユーザー本体を削除
    db.delete(user)
    db.commit()
    return {"status": "SUCCESS", "message": "退会処理が完了しました"}


@app.post("/api/v1/items")
async def create_item(
    item_type: str = Form(...),
    name: str = Form(...),
    category: str = Form(...),
    event_datetime: str = Form(...),
    location: str = Form(...),
    latitude: str = Form(None),
    longitude: str = Form(None),
    color: str = Form(None),
    description: str = Form(None),
    image: UploadFile = File(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    date_str = datetime.now().strftime("%Y%m%d")
    count = db.query(models.Item).filter(models.Item.public_id.like(f"{item_type}-{date_str}-%")).count() + 1
    public_id = f"{item_type}-{date_str}-{count:04d}"

    img_path, img_bytes = None, None
    if image:
        img_bytes = await image.read()
        filename = f"{uuid.uuid4()}_{image.filename}"
        img_path = os.path.join("uploads", filename)
        with open(img_path, "wb") as f:
            f.write(img_bytes)

    lat_val = float(latitude) if latitude not in (None, "") else None
    lng_val = float(longitude) if longitude not in (None, "") else None

    new_item = models.Item(
        public_id=public_id,
        user_id=current_user.user_id,
        item_type=item_type,
        name=name,
        category=category,
        color=color,
        description=description,
        event_datetime=datetime.fromisoformat(event_datetime),
        location=location,
        latitude=lat_val,
        longitude=lng_val,
        image_path=img_path
    )
    db.add(new_item)
    db.commit()
    db.refresh(new_item)

    feat_json = ai.extract_hsv_features(img_bytes) if img_bytes else None
    feat = models.ItemFeature(item_id=new_item.item_id, embedding_json=feat_json, processing_status="COMPLETED")
    db.add(feat)
    db.commit()

    opp_type = "FOUND" if item_type == "LOST" else "LOST"
    opp_items = db.query(models.Item).filter(models.Item.item_type == opp_type, models.Item.status == "ACTIVE").all()

    for opp in opp_items:
        opp_feat = db.query(models.ItemFeature).filter(models.ItemFeature.item_id == opp.item_id).first()
        lost = new_item if item_type == "LOST" else opp
        found = opp if item_type == "LOST" else new_item
        lost_f = feat if item_type == "LOST" else opp_feat
        found_f = opp_feat if item_type == "LOST" else feat

        score, sim, reasons = ai.calculate_match(lost, found, lost_f, found_f)
        if score >= 0.2:
            match_rec = models.Match(lost_item_id=lost.item_id, found_item_id=found.item_id, image_similarity=sim, total_score=score, match_reason=reasons)
            db.merge(match_rec)

    db.commit()
    return {"publicId": public_id, "itemId": new_item.item_id}


@app.get("/api/v1/items/{item_id}/matches")
def get_item_matches(
    item_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    
    # ① 指定された投稿を取得する
    item = db.query(models.Item).filter(
        models.Item.item_id == item_id
    ).first()

    # 投稿が存在しない、または自分の投稿ではない場合
    if not item or item.user_id != current_user.user_id:
        raise HTTPException(
            status_code=404,
            detail="投稿が見つかりません"
        )
    
    # ② 投稿の種類に応じてMatchテーブルを検索する
    if item.item_type == "LOST":
        matches = db.query(models.Match).filter(
            models.Match.lost_item_id == item_id
        ).order_by(models.Match.total_score.desc()).all()

    elif item.item_type == "FOUND":
        matches = db.query(models.Match).filter(
            models.Match.found_item_id == item_id
        ).order_by(models.Match.total_score.desc()).all()

    else:
        raise HTTPException(400, "投稿の種類が正しくありません")

    # ③ マッチング候補の情報をまとめる
    result = []

    for match in matches:

        # 相手側の投稿IDを取得する
        if item.item_type == "LOST":
            candidate_id = match.found_item_id
        else:
            candidate_id = match.lost_item_id

        # 相手側の投稿情報を取得する
        candidate = db.query(models.Item).filter(
            models.Item.item_id == candidate_id,
            models.Item.status == "ACTIVE"
        ).first()

        # 投稿が存在しない、またはACTIVEでない場合はスキップ
        if not candidate:
            continue

        # 一致理由をJSON文字列からリストに変換する
        try:
            reasons = json.loads(match.match_reason) if match.match_reason else []
        except (json.JSONDecodeError, TypeError):
            reasons = []

        # ④ 返却するデータをまとめる
        result.append({
            "itemId": candidate.item_id,
            "publicId": candidate.public_id,
            "name": candidate.name,
            "category": candidate.category,
            "color": candidate.color,
            "description": candidate.description,
            "eventDatetime": candidate.event_datetime.isoformat(),
            "location": candidate.location,
            "latitude": float(candidate.latitude) if candidate.latitude is not None else None,
            "longitude": float(candidate.longitude) if candidate.longitude is not None else None,
            "status": candidate.status,
            "totalScore": float(match.total_score),
            "imageSimilarity": float(match.image_similarity or 0),
            "reasons": reasons
        })

    # ⑤ 結果を返す
    return {
        "itemId": item_id,
        "matches": result
    }