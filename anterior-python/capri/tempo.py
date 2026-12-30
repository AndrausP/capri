"""Datas em português, sem depender do locale do sistema."""
from __future__ import annotations

from datetime import datetime

DIAS = ("segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo")


def por_extenso(momento: datetime) -> str:
    return f"{DIAS[momento.weekday()]}, {momento:%d/%m/%Y %H:%M}"
