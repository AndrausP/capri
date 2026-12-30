"""Critérios de aceite da primeira versão, de ponta a ponta com API e canal simulados."""
import asyncio

from capri.app import FALHA, LIMITE, SO_TEXTO, App
from capri.banco import Banco
from capri.cerebro import Cerebro


def test_lembrete_e_marcado_confirmado_e_entregue_na_hora(app, api, canal, relogio):
    api.ferramenta(("criar_lembrete", {"texto": "pagar a internet", "quando": "2027-01-08T09:00"}))
    api.texto("Marcado: sexta, 08/01, às 9h.")
    asyncio.run(app.atender("me lembra de pagar a internet sexta às 9h"))
    assert canal.enviadas == ["Marcado: sexta, 08/01, às 9h."]

    pergunta = api.pedidos[0]["messages"][-1]["content"]
    assert pergunta == "[quarta, 06/01/2027 14:30] me lembra de pagar a internet sexta às 9h"
    resultado = api.pedidos[1]["messages"][-1]["content"][0]
    assert resultado["content"] == "Lembrete 1 marcado para sexta, 08/01/2027 09:00."

    relogio.avancar(days=1, hours=18, minutes=29)  # sexta, 8h59
    asyncio.run(app.entregar_lembretes())
    assert len(canal.enviadas) == 1
    relogio.avancar(minutes=1)
    asyncio.run(app.entregar_lembretes())
    asyncio.run(app.entregar_lembretes())
    assert canal.enviadas[1:] == ["⏰ Lembrete: pagar a internet"]


def test_lembra_no_dia_seguinte_mesmo_depois_de_reiniciar(config, api, canal, relogio, tmp_path):
    def ligar():
        banco = Banco(tmp_path / "capri.db")
        return banco, App(config, banco, canal, Cerebro(config, banco, api.cliente(), relogio), relogio)

    banco, app = ligar()
    api.ferramenta(("guardar_memoria", {"texto": "O Andraus treina às 6h."}))
    api.texto("Anotado.")
    asyncio.run(app.atender("agora eu treino às 6h"))
    banco.fechar()

    relogio.avancar(days=1)
    banco, app = ligar()
    api.texto("Às 6h.")
    asyncio.run(app.atender("que horas eu treino?"))
    banco.fechar()

    pedido = api.pedidos[-1]
    assert "[1] O Andraus treina às 6h. (guardada em 06/01/2027)" in pedido["system"][1]["text"]
    assert [m["role"] for m in pedido["messages"]] == ["user", "assistant", "user"]


def test_lembrete_atrasado_avisa_o_horario_original(app, banco, canal, relogio):
    banco.criar_lembrete("tomar água", relogio())
    relogio.avancar(hours=2)
    asyncio.run(app.entregar_lembretes())
    assert "Era para quarta, 06/01/2027 14:30" in canal.enviadas[0]


def test_lembrete_nao_se_perde_com_o_canal_fora_do_ar(app, banco, canal, relogio):
    async def cenario():
        banco.criar_lembrete("tomar água", relogio())
        canal.fora_do_ar = True
        vigia = asyncio.create_task(app.vigiar_lembretes())
        await asyncio.sleep(0.05)
        assert not vigia.done()
        vigia.cancel()

    asyncio.run(cenario())
    assert len(banco.lembretes_pendentes()) == 1
    canal.fora_do_ar = False
    asyncio.run(app.entregar_lembretes())
    assert canal.enviadas == ["⏰ Lembrete: tomar água"]


def test_falha_da_api_avisa_e_a_proxima_mensagem_funciona(app, api, canal):
    api.erro(529, "overloaded_error")
    api.texto("Oi.")
    canal.entrada = ["oi", "oi de novo"]
    asyncio.run(app.ouvir())
    assert canal.enviadas[0].startswith(FALHA.split("(")[0])
    assert canal.enviadas[1] == "Oi."


def test_erro_inesperado_numa_mensagem_nao_derruba_o_servico(app, api, canal):
    canal.entrada = ["primeira", "segunda"]  # sem resposta programada, a primeira estoura
    asyncio.run(app.ouvir())
    assert len(api.pedidos) == 2


def test_mensagem_sem_texto_nao_chama_a_api(app, api, canal):
    asyncio.run(app.atender(None))
    assert canal.enviadas == [SO_TEXTO] and api.pedidos == []


def test_teto_diario_para_de_gastar_e_zera_no_dia_seguinte(app, api, banco, canal, relogio):
    for _ in range(10):
        banco.registrar_uso("m", 1, 0, 0, 1, relogio())
    asyncio.run(app.atender("oi"))
    assert canal.enviadas == [LIMITE] and api.pedidos == []
    relogio.avancar(hours=10)  # passa da meia-noite local
    api.texto("Voltei.")
    asyncio.run(app.atender("oi"))
    assert canal.enviadas[-1] == "Voltei."
