import asyncio

import pytest

from capri.cerebro import MAX_PASSOS, SemResposta


def perguntar(app, texto="oi"):
    app.banco.salvar_mensagem("user", texto, app.relogio())
    return asyncio.run(app.cerebro.responder())


def test_resultados_voltam_juntos_e_o_raciocinio_volta_intacto(app, api):
    api.ferramenta(("listar_lembretes", {}), ("cancelar_lembrete", {"id": 99}))
    api.texto("Nada marcado.")
    assert perguntar(app) == "Nada marcado."

    primeiro, segundo = api.pedidos
    assert segundo["messages"][: len(primeiro["messages"])] == primeiro["messages"]
    assistente, resultados = segundo["messages"][-2:]
    assert assistente["content"][0]["signature"] == "assinatura0"
    assert [r["tool_use_id"] for r in resultados["content"]] == ["toolu_0_0", "toolu_0_1"]
    assert "is_error" not in resultados["content"][0]
    assert resultados["content"][1]["is_error"] is True


def test_sistema_nao_muda_no_meio_do_turno(app, api):
    api.ferramenta(("guardar_memoria", {"texto": "Fato novo."}))
    api.texto("Ok.")
    perguntar(app)
    assert api.pedidos[0]["system"] == api.pedidos[1]["system"]


@pytest.mark.parametrize("motivo", ["max_tokens", "refusal", "schema_enforcement_failed"])
def test_parada_antecipada_nao_executa_ferramenta(app, api, banco, motivo):
    chamada = {"type": "tool_use", "id": "t", "name": "guardar_memoria", "input": {"texto": "x"}}
    api.parada(motivo, [chamada])
    with pytest.raises(SemResposta):
        perguntar(app)
    assert banco.memorias(10) == []


def test_laco_infinito_de_ferramenta_e_interrompido(app, api):
    for _ in range(MAX_PASSOS):
        api.ferramenta(("listar_lembretes", {}))
    with pytest.raises(SemResposta):
        perguntar(app)
    assert len(api.pedidos) == MAX_PASSOS


def test_uso_e_registrado(app, api, banco):
    api.texto("Oi.")
    perguntar(app)
    assert tuple(banco.con.execute("SELECT * FROM uso").fetchone())[1:] == (
        "claude-opus-5-6", 100, 50, 0, 20,
    )
