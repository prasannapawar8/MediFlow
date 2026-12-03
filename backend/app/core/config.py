"""Environment-driven settings (prefix ``MEDIFLOW_``)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]

DEFAULT_CORS_ORIGINS = (
    "http://127.0.0.1:8000,http://localhost:8000,"
    "http://127.0.0.1:5500,http://localhost:5500,null"
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MEDIFLOW_", protected_namespaces=())

    db_path: Path = REPO_ROOT / "backend" / "data" / "hospital.db"
    model_path: Path = REPO_ROOT / "ml" / "models" / "waiting_time_model.pkl"
    model_meta_path: Path = REPO_ROOT / "ml" / "models" / "model_meta.json"
    cors_origins: str = DEFAULT_CORS_ORIGINS
    frontend_dir: Path = REPO_ROOT / "frontend"

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
