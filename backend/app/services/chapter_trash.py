from datetime import datetime, timezone

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models import Chapter


def move_to_trash(db: Session, chapter: Chapter) -> None:
    # Retain the chapter ID, order and version history. Filing is not a manuscript edit.
    db.execute(update(Chapter).where(Chapter.id == chapter.id, Chapter.deleted_at.is_(None)).values(
        deleted_at=datetime.now(timezone.utc), updated_at=Chapter.updated_at,
    ))
    db.commit()
