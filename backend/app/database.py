from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, ORMExecuteState, Session, sessionmaker, with_loader_criteria

from app.config import settings


class Base(DeclarativeBase):
    pass


connect_args = {}
if settings.database_url.startswith("sqlite"):
    connect_args = {"check_same_thread": False}

engine = create_engine(settings.database_url, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


if settings.database_url.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def set_sqlite_pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=30000")
        cursor.close()


@event.listens_for(Session, "do_orm_execute")
def hide_deleted_chapters(state: ORMExecuteState) -> None:
    # Apply to lists, aggregates, AI context, exports and relationship loads alike.
    if state.is_select and not state.is_column_load and not state.execution_options.get("include_deleted_chapters"):
        from app.models import Chapter
        state.statement = state.statement.options(with_loader_criteria(
            Chapter, lambda row: row.deleted_at.is_(None), include_aliases=True, propagate_to_loaders=False,
        ))


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
