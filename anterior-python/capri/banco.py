"""Persistência em SQLite: conversa, memórias, lembretes, uso da API e estado dos canais.

Datas são guardadas em segundos UTC; quem exibe converte para o fuso do usuário.
"""
from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

ESQUEMA = """
CREATE TABLE IF NOT EXISTS mensagens (
    id INTEGER PRIMARY KEY, papel TEXT NOT NULL CHECK (papel IN ('user', 'assistant')),
    texto TEXT NOT NULL, quando INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memorias (
    id INTEGER PRIMARY KEY AUTOINCREMENT, texto TEXT NOT NULL, quando INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lembretes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, texto TEXT NOT NULL, quando INTEGER NOT NULL,
    situacao TEXT NOT NULL DEFAULT 'pendente'
        CHECK (situacao IN ('pendente', 'entregue', 'cancelado'))
);
CREATE INDEX IF NOT EXISTS lembretes_pendentes ON lembretes (quando) WHERE situacao = 'pendente';
CREATE TABLE IF NOT EXISTS uso (
    quando INTEGER NOT NULL, modelo TEXT NOT NULL, entrada INTEGER NOT NULL,
    cache_leitura INTEGER NOT NULL, cache_escrita INTEGER NOT NULL, saida INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS estado (chave TEXT PRIMARY KEY, valor TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS indice USING fts5 (
    texto, tipo UNINDEXED, origem UNINDEXED, tokenize = 'unicode61 remove_diacritics 2'
);
"""

# A janela de conversa enviada ao modelo tem de BLOCO a 2 * BLOCO - 1 mensagens. Cortar de bloco
# em bloco, e não a cada mensagem, mantém o começo igual entre chamadas e aproveita o cache.
BLOCO = 30


@dataclass(frozen=True)
class Registro:
    id: int
    texto: str
    quando: datetime
    papel: str = ""


def _epoch(momento: datetime) -> int:
    return int(momento.timestamp())


def _registro(linha: sqlite3.Row) -> Registro:
    dados = dict(linha)
    dados["quando"] = datetime.fromtimestamp(dados["quando"], timezone.utc)
    return Registro(**dados)


class Banco:
    def __init__(self, caminho: Path | str):
        if isinstance(caminho, Path):
            caminho.parent.mkdir(parents=True, exist_ok=True)
        self.con = sqlite3.connect(caminho, autocommit=True)
        self.con.row_factory = sqlite3.Row
        self.con.execute("PRAGMA journal_mode = WAL")
        self.con.executescript(ESQUEMA)

    def fechar(self) -> None:
        self.con.close()

    def _indexar(self, texto: str, tipo: str, origem: int) -> None:
        self.con.execute("INSERT INTO indice VALUES (?, ?, ?)", (texto, tipo, origem))

    # Conversa

    def salvar_mensagem(self, papel: str, texto: str, quando: datetime) -> None:
        cur = self.con.execute(
            "INSERT INTO mensagens (papel, texto, quando) VALUES (?, ?, ?)",
            (papel, texto, _epoch(quando)),
        )
        self._indexar(texto, "conversa", cur.lastrowid)

    def conversa_recente(self) -> list[Registro]:
        total = self.con.execute("SELECT count(*) FROM mensagens").fetchone()[0]
        pular = max(0, (total - BLOCO) // BLOCO * BLOCO)
        linhas = self.con.execute(
            "SELECT id, papel, texto, quando FROM mensagens ORDER BY id LIMIT -1 OFFSET ?", (pular,)
        )
        return [_registro(linha) for linha in linhas]

    # Memórias

    def guardar_memoria(self, texto: str, quando: datetime) -> int:
        cur = self.con.execute(
            "INSERT INTO memorias (texto, quando) VALUES (?, ?)", (texto, _epoch(quando))
        )
        self._indexar(texto, "memoria", cur.lastrowid)
        return cur.lastrowid

    def esquecer_memoria(self, id_: int) -> bool:
        self.con.execute("DELETE FROM indice WHERE tipo = 'memoria' AND origem = ?", (id_,))
        return self.con.execute("DELETE FROM memorias WHERE id = ?", (id_,)).rowcount > 0

    def memorias(self, limite: int) -> list[Registro]:
        linhas = self.con.execute(
            "SELECT * FROM (SELECT id, texto, quando FROM memorias ORDER BY id DESC LIMIT ?)"
            " ORDER BY id",
            (limite,),
        )
        return [_registro(linha) for linha in linhas]

    def buscar(self, consulta: str, limite: int = 10) -> list[tuple[str, Registro]]:
        """Procura em memórias e conversas. Devolve pares (tipo, registro), do mais relevante."""
        palavras = re.findall(r"\w+", consulta)
        if not palavras:
            return []
        linhas = self.con.execute(
            """
            SELECT i.tipo, i.origem AS id, i.texto, coalesce(m.papel, '') AS papel,
                   coalesce(m.quando, r.quando) AS quando
            FROM indice i
            LEFT JOIN mensagens m ON i.tipo = 'conversa' AND m.id = i.origem
            LEFT JOIN memorias r ON i.tipo = 'memoria' AND r.id = i.origem
            WHERE indice MATCH ? ORDER BY rank LIMIT ?
            """,
            (" OR ".join(f'"{p}"*' for p in palavras), limite),
        )
        achados = []
        for linha in linhas:
            dados = dict(linha)
            tipo = dados.pop("tipo")
            dados["quando"] = datetime.fromtimestamp(dados["quando"], timezone.utc)
            achados.append((tipo, Registro(**dados)))
        return achados

    # Lembretes

    def criar_lembrete(self, texto: str, quando: datetime) -> int:
        return self.con.execute(
            "INSERT INTO lembretes (texto, quando) VALUES (?, ?)", (texto, _epoch(quando))
        ).lastrowid

    def lembretes_pendentes(self, ate: datetime | None = None) -> list[Registro]:
        linhas = self.con.execute(
            "SELECT id, texto, quando FROM lembretes"
            " WHERE situacao = 'pendente' AND quando <= ? ORDER BY quando, id",
            (_epoch(ate) if ate else 2**62,),
        )
        return [_registro(linha) for linha in linhas]

    def encerrar_lembrete(self, id_: int, situacao: str) -> bool:
        return (
            self.con.execute(
                "UPDATE lembretes SET situacao = ? WHERE id = ? AND situacao = 'pendente'",
                (situacao, id_),
            ).rowcount
            > 0
        )

    # Uso da API

    def registrar_uso(
        self, modelo: str, entrada: int, cache_leitura: int, cache_escrita: int, saida: int,
        quando: datetime,
    ) -> None:
        self.con.execute(
            "INSERT INTO uso VALUES (?, ?, ?, ?, ?, ?)",
            (_epoch(quando), modelo, entrada, cache_leitura, cache_escrita, saida),
        )

    def chamadas_desde(self, inicio: datetime) -> int:
        return self.con.execute(
            "SELECT count(*) FROM uso WHERE quando >= ?", (_epoch(inicio),)
        ).fetchone()[0]

    # Estado dos canais

    def ler_estado(self, chave: str) -> str | None:
        linha = self.con.execute("SELECT valor FROM estado WHERE chave = ?", (chave,)).fetchone()
        return linha["valor"] if linha else None

    def gravar_estado(self, chave: str, valor: str) -> None:
        self.con.execute("INSERT OR REPLACE INTO estado VALUES (?, ?)", (chave, valor))
