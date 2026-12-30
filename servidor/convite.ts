import { Banco } from "../core/banco.ts";
import { relogioReal } from "../core/tempo.ts";
import { lerConfig } from "./config.ts";
import { Login } from "./login.ts";

const config = lerConfig();
const banco = new Banco(config.banco);
console.log(`Abra no aparelho que vai entrar, em até 1 hora:\n${new Login(banco, config.endereco, relogioReal).convidar()}`);
banco.fechar();
